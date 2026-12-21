package sync

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sync"
)

const (
	encryptedMagic          = "WVENC1"
	encryptedMagicV2        = "WVENC2"
	encryptedSaltSize       = 16
	encryptedNonceSize      = 12
	encryptedKeySize        = 32
	defaultPBKDF2Iterations = 100_000
	minPBKDF2Iterations     = 10_000
	maxMasterKeyCache       = 64
	maxLegacyKeyCache       = 256
)

var (
	errInvalidCiphertext = errors.New("sync file is corrupted or not a valid encrypted payload")
	errDecryptFailed     = errors.New("failed to decrypt sync file: invalid passphrase or tampered data")
)

// pbkdf2HMACSHA256 implements RFC 2898 PBKDF2-HMAC-SHA256 using Go stdlib only.
func pbkdf2HMACSHA256(password, salt []byte, iter, keyLen int) []byte {
	hashLen := sha256.Size
	numBlocks := (keyLen + hashLen - 1) / hashLen
	dk := make([]byte, 0, numBlocks*hashLen)
	var blockIdx [4]byte
	for block := 1; block <= numBlocks; block++ {
		binary.BigEndian.PutUint32(blockIdx[:], uint32(block))
		mac := hmac.New(sha256.New, password)
		_, _ = mac.Write(salt)
		_, _ = mac.Write(blockIdx[:])
		u := mac.Sum(nil)
		t := make([]byte, len(u))
		copy(t, u)
		for i := 1; i < iter; i++ {
			mac.Reset()
			_, _ = mac.Write(u)
			u = mac.Sum(u[:0])
			for j := range t {
				t[j] ^= u[j]
			}
		}
		dk = append(dk, t...)
	}
	return dk[:keyLen]
}

// hkdfSHA256 implements single-block RFC 5869 HKDF-SHA256 (keyLen <= 32).
func hkdfSHA256(ikm, salt []byte, info string, keyLen int) []byte {
	extract := hmac.New(sha256.New, salt)
	_, _ = extract.Write(ikm)
	prk := extract.Sum(nil)

	expand := hmac.New(sha256.New, prk)
	_, _ = expand.Write([]byte(info))
	_, _ = expand.Write([]byte{1})
	okm := expand.Sum(nil)
	return okm[:keyLen]
}

type masterKeyCacheKey struct {
	iter uint32
	salt [encryptedSaltSize]byte
}

type boundedKeyCache[K comparable] struct {
	max   int
	items map[K][]byte
	order []K
}

func newBoundedKeyCache[K comparable](maxEntries int) boundedKeyCache[K] {
	return boundedKeyCache[K]{
		max:   maxEntries,
		items: make(map[K][]byte),
		order: make([]K, 0, maxEntries),
	}
}

func (c *boundedKeyCache[K]) get(k K) ([]byte, bool) {
	v, ok := c.items[k]
	return v, ok
}

func (c *boundedKeyCache[K]) put(k K, v []byte) {
	if _, exists := c.items[k]; exists {
		c.items[k] = v
		return
	}
	if len(c.order) >= c.max && len(c.order) > 0 {
		oldest := c.order[0]
		c.order[0] = *new(K)
		c.order = c.order[1:]
		delete(c.items, oldest)
	}
	c.items[k] = v
	c.order = append(c.order, k)
}

// EncryptedAdapter wraps any FileAdapter with AES-256-GCM authenticated encryption.
// New writes emit WVENC2: a PBKDF2-HMAC-SHA256 master key derived once per vaultSalt,
// paired with a fresh random fileSalt + HKDF-SHA256 per-file key and a fresh 96-bit
// nonce. ReadFile seamlessly decrypts both WVENC2 and legacy WVENC1 envelopes.
type EncryptedAdapter struct {
	inner      FileAdapter
	passphrase []byte
	iterations int
	randReader io.Reader

	vaultMu        sync.Mutex
	writeVaultSalt [encryptedSaltSize]byte
	hasVaultSalt   bool

	deriveMu    sync.Mutex
	masterCache boundedKeyCache[masterKeyCacheKey]
	legacyCache boundedKeyCache[[encryptedSaltSize]byte]
}

// NewEncryptedAdapter wraps inner with AES-256-GCM encryption derived from passphrase.
func NewEncryptedAdapter(inner FileAdapter, passphrase string) (*EncryptedAdapter, error) {
	return NewEncryptedAdapterWithIterations(inner, passphrase, defaultPBKDF2Iterations)
}

// NewEncryptedAdapterWithIterations allows tuning PBKDF2 iteration count (minimum 10,000).
func NewEncryptedAdapterWithIterations(inner FileAdapter, passphrase string, iterations int) (*EncryptedAdapter, error) {
	if inner == nil {
		return nil, errors.New("inner FileAdapter is required")
	}
	if passphrase == "" {
		return nil, errors.New("encryption passphrase is required")
	}
	if iterations < minPBKDF2Iterations {
		iterations = minPBKDF2Iterations
	}
	return &EncryptedAdapter{
		inner:       inner,
		passphrase:  []byte(passphrase),
		iterations:  iterations,
		randReader:  rand.Reader,
		masterCache: newBoundedKeyCache[masterKeyCacheKey](maxMasterKeyCache),
		legacyCache: newBoundedKeyCache[[encryptedSaltSize]byte](maxLegacyKeyCache),
	}, nil
}

// Inner returns the wrapped FileAdapter.
func (a *EncryptedAdapter) Inner() FileAdapter {
	return a.inner
}

// SwapInner replaces the underlying FileAdapter while preserving the cached PBKDF2 master keys.
func (a *EncryptedAdapter) SwapInner(inner FileAdapter) {
	a.vaultMu.Lock()
	a.inner = inner
	a.vaultMu.Unlock()
}

func (a *EncryptedAdapter) currentInner() FileAdapter {
	a.vaultMu.Lock()
	defer a.vaultMu.Unlock()
	return a.inner
}

func (a *EncryptedAdapter) ensureWriteVaultSalt() ([encryptedSaltSize]byte, error) {
	a.vaultMu.Lock()
	defer a.vaultMu.Unlock()
	if a.hasVaultSalt {
		return a.writeVaultSalt, nil
	}
	if _, err := io.ReadFull(a.randReader, a.writeVaultSalt[:]); err != nil {
		return [encryptedSaltSize]byte{}, fmt.Errorf("generate vault salt: %w", err)
	}
	a.hasVaultSalt = true
	return a.writeVaultSalt, nil
}

func (a *EncryptedAdapter) deriveMasterKey(salt [encryptedSaltSize]byte, iter uint32) []byte {
	k := masterKeyCacheKey{iter: iter, salt: salt}
	a.deriveMu.Lock()
	defer a.deriveMu.Unlock()
	if cached, ok := a.masterCache.get(k); ok {
		return cached
	}
	key := pbkdf2HMACSHA256(a.passphrase, salt[:], int(iter), encryptedKeySize)
	a.masterCache.put(k, key)
	return key
}

func (a *EncryptedAdapter) deriveLegacyKey(salt []byte) []byte {
	var saltArr [encryptedSaltSize]byte
	copy(saltArr[:], salt)
	a.deriveMu.Lock()
	defer a.deriveMu.Unlock()
	if cached, ok := a.legacyCache.get(saltArr); ok {
		return cached
	}
	key := pbkdf2HMACSHA256(a.passphrase, salt, a.iterations, encryptedKeySize)
	a.legacyCache.put(saltArr, key)
	return key
}

func encryptedAAD(salt []byte, relPath string) []byte {
	aad := make([]byte, 0, len(encryptedMagic)+len(salt)+len(relPath))
	aad = append(aad, encryptedMagic...)
	aad = append(aad, salt...)
	aad = append(aad, relPath...)
	return aad
}

func encryptedAADV2(iterBuf []byte, vaultSalt, fileSalt []byte, relPath string) []byte {
	aad := make([]byte, 0, len(encryptedMagicV2)+len(iterBuf)+len(vaultSalt)+len(fileSalt)+len(relPath))
	aad = append(aad, encryptedMagicV2...)
	aad = append(aad, iterBuf...)
	aad = append(aad, vaultSalt...)
	aad = append(aad, fileSalt...)
	aad = append(aad, relPath...)
	return aad
}

// EnsureDir delegates to the underlying adapter.
func (a *EncryptedAdapter) EnsureDir(ctx context.Context, relPath string) error {
	return a.currentInner().EnsureDir(ctx, relPath)
}

// DeleteFile delegates to the underlying adapter.
func (a *EncryptedAdapter) DeleteFile(ctx context.Context, relPath string) error {
	return a.currentInner().DeleteFile(ctx, relPath)
}

// WriteFile encrypts data with WVENC2 (AES-256-GCM using a cached PBKDF2 master key,
// fresh random fileSalt via HKDF-SHA256, and fresh 96-bit nonce).
func (a *EncryptedAdapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	vaultSalt, err := a.ensureWriteVaultSalt()
	if err != nil {
		return err
	}
	var fileSalt [encryptedSaltSize]byte
	if _, err := io.ReadFull(a.randReader, fileSalt[:]); err != nil {
		return fmt.Errorf("generate file salt: %w", err)
	}
	var nonce [encryptedNonceSize]byte
	if _, err := io.ReadFull(a.randReader, nonce[:]); err != nil {
		return fmt.Errorf("generate nonce: %w", err)
	}
	iter := uint32(a.iterations)
	masterKey := a.deriveMasterKey(vaultSalt, iter)
	fileKey := hkdfSHA256(masterKey, fileSalt[:], "weave-sync-v2:"+cleaned, encryptedKeySize)
	block, err := aes.NewCipher(fileKey)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}

	headerLen := len(encryptedMagicV2) + 4 + encryptedSaltSize + encryptedSaltSize + encryptedNonceSize
	out := make([]byte, headerLen, headerLen+len(data)+gcm.Overhead())
	pos := copy(out, encryptedMagicV2)
	binary.BigEndian.PutUint32(out[pos:pos+4], iter)
	iterBuf := out[pos : pos+4]
	pos += 4
	pos += copy(out[pos:pos+encryptedSaltSize], vaultSalt[:])
	pos += copy(out[pos:pos+encryptedSaltSize], fileSalt[:])
	copy(out[pos:pos+encryptedNonceSize], nonce[:])

	aad := encryptedAADV2(iterBuf, vaultSalt[:], fileSalt[:], cleaned)
	out = gcm.Seal(out, nonce[:], data, aad)
	return a.currentInner().WriteFile(ctx, cleaned, out)
}

// ReadFile reads and authenticates/decrypts WVENC2 or legacy WVENC1 envelopes.
func (a *EncryptedAdapter) ReadFile(ctx context.Context, relPath string) ([]byte, error) {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return nil, err
	}
	raw, err := a.currentInner().ReadFile(ctx, cleaned)
	if err != nil {
		return nil, err
	}
	if len(raw) >= len(encryptedMagicV2) && bytes.Equal(raw[:len(encryptedMagicV2)], []byte(encryptedMagicV2)) {
		return a.decryptV2(cleaned, raw)
	}
	if len(raw) >= len(encryptedMagic) && bytes.Equal(raw[:len(encryptedMagic)], []byte(encryptedMagic)) {
		return a.decryptV1(cleaned, raw)
	}
	return nil, errInvalidCiphertext
}

func (a *EncryptedAdapter) decryptV2(cleaned string, raw []byte) ([]byte, error) {
	headerLen := len(encryptedMagicV2) + 4 + encryptedSaltSize + encryptedSaltSize + encryptedNonceSize
	if len(raw) < headerLen {
		return nil, errInvalidCiphertext
	}
	pos := len(encryptedMagicV2)
	iterBuf := raw[pos : pos+4]
	iter := binary.BigEndian.Uint32(iterBuf)
	if iter < minPBKDF2Iterations || iter > 10_000_000 {
		return nil, errInvalidCiphertext
	}
	pos += 4
	var vaultSalt [encryptedSaltSize]byte
	copy(vaultSalt[:], raw[pos:pos+encryptedSaltSize])
	pos += encryptedSaltSize
	fileSalt := raw[pos : pos+encryptedSaltSize]
	pos += encryptedSaltSize
	nonce := raw[pos : pos+encryptedNonceSize]
	ciphertext := raw[headerLen:]

	masterKey := a.deriveMasterKey(vaultSalt, iter)
	fileKey := hkdfSHA256(masterKey, fileSalt, "weave-sync-v2:"+cleaned, encryptedKeySize)
	block, err := aes.NewCipher(fileKey)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, encryptedAADV2(iterBuf, vaultSalt[:], fileSalt, cleaned))
	if err != nil {
		return nil, errDecryptFailed
	}
	return plaintext, nil
}

func (a *EncryptedAdapter) decryptV1(cleaned string, raw []byte) ([]byte, error) {
	headerLen := len(encryptedMagic) + encryptedSaltSize + encryptedNonceSize
	if len(raw) < headerLen {
		return nil, errInvalidCiphertext
	}
	salt := raw[len(encryptedMagic) : len(encryptedMagic)+encryptedSaltSize]
	nonce := raw[len(encryptedMagic)+encryptedSaltSize : headerLen]
	ciphertext := raw[headerLen:]

	key := a.deriveLegacyKey(salt)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, encryptedAAD(salt, cleaned))
	if err != nil {
		return nil, errDecryptFailed
	}
	return plaintext, nil
}

// writeLegacyV1ForTest encrypts a payload in WVENC1 format (used by unit tests to verify read fallback).
func (a *EncryptedAdapter) writeLegacyV1ForTest(ctx context.Context, relPath string, data []byte) error {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	var salt [encryptedSaltSize]byte
	if _, err := io.ReadFull(a.randReader, salt[:]); err != nil {
		return err
	}
	var nonce [encryptedNonceSize]byte
	if _, err := io.ReadFull(a.randReader, nonce[:]); err != nil {
		return err
	}
	key := a.deriveLegacyKey(salt[:])
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	headerLen := len(encryptedMagic) + encryptedSaltSize + encryptedNonceSize
	out := make([]byte, headerLen, headerLen+len(data)+gcm.Overhead())
	copy(out, encryptedMagic)
	copy(out[len(encryptedMagic):], salt[:])
	copy(out[len(encryptedMagic)+encryptedSaltSize:], nonce[:])
	out = gcm.Seal(out, nonce[:], data, encryptedAAD(salt[:], cleaned))
	return a.currentInner().WriteFile(ctx, cleaned, out)
}
