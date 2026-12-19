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
	encryptedSaltSize       = 16
	encryptedNonceSize      = 12
	encryptedKeySize        = 32
	defaultPBKDF2Iterations = 100_000
	minPBKDF2Iterations     = 10_000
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

// EncryptedAdapter wraps any FileAdapter with AES-256-GCM authenticated
// encryption using PBKDF2-HMAC-SHA256 key derivation and a fresh random salt
// and 96-bit nonce for every written file.
type EncryptedAdapter struct {
	inner      FileAdapter
	passphrase []byte
	iterations int
	randReader io.Reader

	cacheMu  sync.RWMutex
	keyCache map[[encryptedSaltSize]byte][]byte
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
		inner:      inner,
		passphrase: []byte(passphrase),
		iterations: iterations,
		randReader: rand.Reader,
		keyCache:   make(map[[encryptedSaltSize]byte][]byte),
	}, nil
}

func (a *EncryptedAdapter) deriveKey(salt []byte) []byte {
	var saltArr [encryptedSaltSize]byte
	copy(saltArr[:], salt)
	a.cacheMu.RLock()
	if cached, ok := a.keyCache[saltArr]; ok {
		a.cacheMu.RUnlock()
		return cached
	}
	a.cacheMu.RUnlock()

	key := pbkdf2HMACSHA256(a.passphrase, salt, a.iterations, encryptedKeySize)
	a.cacheMu.Lock()
	if len(a.keyCache) > 256 {
		a.keyCache = make(map[[encryptedSaltSize]byte][]byte)
	}
	a.keyCache[saltArr] = key
	a.cacheMu.Unlock()
	return key
}

func encryptedAAD(salt []byte, relPath string) []byte {
	aad := make([]byte, 0, len(encryptedMagic)+len(salt)+len(relPath))
	aad = append(aad, encryptedMagic...)
	aad = append(aad, salt...)
	aad = append(aad, relPath...)
	return aad
}

// EnsureDir delegates to the underlying adapter.
func (a *EncryptedAdapter) EnsureDir(ctx context.Context, relPath string) error {
	return a.inner.EnsureDir(ctx, relPath)
}

// DeleteFile delegates to the underlying adapter.
func (a *EncryptedAdapter) DeleteFile(ctx context.Context, relPath string) error {
	return a.inner.DeleteFile(ctx, relPath)
}

// WriteFile encrypts data with AES-256-GCM using a fresh random salt and nonce.
func (a *EncryptedAdapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return err
	}
	salt := make([]byte, encryptedSaltSize)
	if _, err := io.ReadFull(a.randReader, salt); err != nil {
		return fmt.Errorf("generate salt: %w", err)
	}
	nonce := make([]byte, encryptedNonceSize)
	if _, err := io.ReadFull(a.randReader, nonce); err != nil {
		return fmt.Errorf("generate nonce: %w", err)
	}
	key := a.deriveKey(salt)
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	aad := encryptedAAD(salt, cleaned)
	ciphertext := gcm.Seal(nil, nonce, data, aad)

	out := make([]byte, 0, len(encryptedMagic)+len(salt)+len(nonce)+len(ciphertext))
	out = append(out, encryptedMagic...)
	out = append(out, salt...)
	out = append(out, nonce...)
	out = append(out, ciphertext...)
	return a.inner.WriteFile(ctx, cleaned, out)
}

// ReadFile reads and authenticates/decrypts relPath using AES-256-GCM.
func (a *EncryptedAdapter) ReadFile(ctx context.Context, relPath string) ([]byte, error) {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return nil, err
	}
	raw, err := a.inner.ReadFile(ctx, cleaned)
	if err != nil {
		return nil, err
	}
	headerLen := len(encryptedMagic) + encryptedSaltSize + encryptedNonceSize
	if len(raw) < headerLen || !bytes.Equal(raw[:len(encryptedMagic)], []byte(encryptedMagic)) {
		return nil, errInvalidCiphertext
	}
	salt := raw[len(encryptedMagic) : len(encryptedMagic)+encryptedSaltSize]
	nonce := raw[len(encryptedMagic)+encryptedSaltSize : headerLen]
	ciphertext := raw[headerLen:]

	key := a.deriveKey(salt)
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
