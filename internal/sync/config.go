package sync

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"parallel/internal/runtimeinfo"
	"parallel/internal/workspace"
)

const (
	ConfigFileName = "sync-config.json"

	ProviderLocal  = "local"
	ProviderWebDAV = "webdav"
	ProviderS3     = "s3"
)

// Config holds local-only sync provider settings and credentials.
// It is stored EXCLUSIVELY in 0600 <dbDir>/runtime/sync-config.json (in a 0700 dir)
// and NEVER persisted inside workspace.db or .parallel backups.
type Config struct {
	Enabled        bool   `json:"enabled"`
	Provider       string `json:"provider"`
	LocalDir       string `json:"localDir,omitempty"`
	WebDAVURL      string `json:"webdavUrl,omitempty"`
	WebDAVUsername string `json:"webdavUsername,omitempty"`
	WebDAVPassword string `json:"webdavPassword,omitempty"`
	WebDAVToken    string `json:"webdavToken,omitempty"`
	S3Endpoint     string `json:"s3Endpoint,omitempty"`
	S3Region       string `json:"s3Region,omitempty"`
	S3Bucket       string `json:"s3Bucket,omitempty"`
	S3Prefix       string `json:"s3Prefix,omitempty"`
	S3AccessKey    string `json:"s3AccessKey,omitempty"`
	S3SecretKey    string `json:"s3SecretKey,omitempty"`
	S3PathStyle    *bool  `json:"s3PathStyle,omitempty"`
	Encrypted      bool   `json:"encrypted,omitempty"`
	Passphrase     string `json:"passphrase,omitempty"`
	UpdatedAt      string `json:"updatedAt,omitempty"`
}

// PublicConfig is the redacted view of Config safe for HTTP responses.
type PublicConfig struct {
	Enabled        bool   `json:"enabled"`
	Provider       string `json:"provider"`
	LocalDir       string `json:"localDir,omitempty"`
	WebDAVURL      string `json:"webdavUrl,omitempty"`
	WebDAVUsername string `json:"webdavUsername,omitempty"`
	HasPassword    bool   `json:"hasPassword,omitempty"`
	HasToken       bool   `json:"hasToken,omitempty"`
	S3Endpoint     string `json:"s3Endpoint,omitempty"`
	S3Region       string `json:"s3Region,omitempty"`
	S3Bucket       string `json:"s3Bucket,omitempty"`
	S3Prefix       string `json:"s3Prefix,omitempty"`
	S3AccessKey    string `json:"s3AccessKey,omitempty"`
	HasSecretKey   bool   `json:"hasSecretKey,omitempty"`
	S3PathStyle    bool   `json:"s3PathStyle"`
	Encrypted      bool   `json:"encrypted"`
	HasPassphrase  bool   `json:"hasPassphrase,omitempty"`
	UpdatedAt      string `json:"updatedAt,omitempty"`
}

// Public returns a secret-redacted copy of Config.
func (c Config) Public() PublicConfig {
	pathStyle := true
	if c.S3PathStyle != nil {
		pathStyle = *c.S3PathStyle
	}
	return PublicConfig{
		Enabled:        c.Enabled,
		Provider:       c.Provider,
		LocalDir:       c.LocalDir,
		WebDAVURL:      c.WebDAVURL,
		WebDAVUsername: c.WebDAVUsername,
		HasPassword:    c.WebDAVPassword != "",
		HasToken:       c.WebDAVToken != "",
		S3Endpoint:     c.S3Endpoint,
		S3Region:       c.S3Region,
		S3Bucket:       c.S3Bucket,
		S3Prefix:       c.S3Prefix,
		S3AccessKey:    c.S3AccessKey,
		HasSecretKey:   c.S3SecretKey != "",
		S3PathStyle:    pathStyle,
		Encrypted:      c.Encrypted,
		HasPassphrase:  c.Passphrase != "",
		UpdatedAt:      c.UpdatedAt,
	}
}

// NormalizeAndValidate cleans and validates c, preserving existing secrets when
// updating non-secret fields on the same provider.
func (c *Config) NormalizeAndValidate(existing *Config) error {
	c.Provider = strings.ToLower(strings.TrimSpace(c.Provider))
	c.LocalDir = strings.TrimSpace(c.LocalDir)
	c.WebDAVURL = strings.TrimSpace(c.WebDAVURL)
	c.WebDAVUsername = strings.TrimSpace(c.WebDAVUsername)
	c.WebDAVToken = strings.TrimSpace(c.WebDAVToken)
	c.S3Endpoint = strings.TrimSpace(c.S3Endpoint)
	c.S3Region = strings.TrimSpace(c.S3Region)
	c.S3Bucket = strings.TrimSpace(c.S3Bucket)
	c.S3Prefix = strings.Trim(strings.TrimSpace(c.S3Prefix), "/")
	c.S3AccessKey = strings.TrimSpace(c.S3AccessKey)

	if existing != nil && existing.Provider == c.Provider {
		if c.WebDAVPassword == "" {
			c.WebDAVPassword = existing.WebDAVPassword
		}
		if c.WebDAVToken == "" {
			c.WebDAVToken = existing.WebDAVToken
		}
		if c.S3SecretKey == "" {
			c.S3SecretKey = existing.S3SecretKey
		}
		if c.Passphrase == "" && c.Encrypted {
			c.Passphrase = existing.Passphrase
		}
	}

	switch c.Provider {
	case ProviderLocal:
		if c.LocalDir == "" {
			return workspace.InvalidInput("请填写本地同步文件夹路径（localDir）。")
		}
	case ProviderWebDAV:
		u, err := url.Parse(c.WebDAVURL)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return workspace.InvalidInput("请填写有效的 WebDAV http/https 地址（webdavUrl）。")
		}
	case ProviderS3:
		u, err := url.Parse(c.S3Endpoint)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return workspace.InvalidInput("请填写有效的 S3 端点地址（s3Endpoint）。")
		}
		if c.S3Bucket == "" || strings.ContainsAny(c.S3Bucket, "/\\ \t\r\n") {
			return workspace.InvalidInput("请填写有效的 S3 存储桶名称（s3Bucket）。")
		}
		if c.S3AccessKey == "" || c.S3SecretKey == "" {
			return workspace.InvalidInput("请填写 S3 访问密钥（s3AccessKey 与 s3SecretKey）。")
		}
		if c.S3Region == "" {
			c.S3Region = "us-east-1"
		}
	default:
		return workspace.InvalidInput("请选择有效的同步方式（local、webdav 或 s3）。")
	}
	if c.Encrypted && c.Passphrase == "" {
		return workspace.InvalidInput("开启端到端加密同步时必须设置口令（passphrase）。")
	}
	c.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	return nil
}

// NewAdapterFromConfig builds the configured FileAdapter, wrapping it with
// EncryptedAdapter when E2E encryption is enabled.
func NewAdapterFromConfig(cfg Config) (FileAdapter, error) {
	var adapter FileAdapter
	var err error
	switch cfg.Provider {
	case ProviderLocal:
		adapter, err = NewLocalDirAdapter(cfg.LocalDir)
	case ProviderWebDAV:
		adapter, err = NewWebDAVAdapter(WebDAVOptions{
			BaseURL:     cfg.WebDAVURL,
			Username:    cfg.WebDAVUsername,
			Password:    cfg.WebDAVPassword,
			BearerToken: cfg.WebDAVToken,
		})
	case ProviderS3:
		pathStyle := true
		if cfg.S3PathStyle != nil {
			pathStyle = *cfg.S3PathStyle
		}
		adapter, err = NewS3Adapter(S3Options{
			Endpoint:     cfg.S3Endpoint,
			Region:       cfg.S3Region,
			Bucket:       cfg.S3Bucket,
			Prefix:       cfg.S3Prefix,
			AccessKey:    cfg.S3AccessKey,
			SecretKey:    cfg.S3SecretKey,
			UsePathStyle: pathStyle,
		})
	default:
		return nil, workspace.InvalidInput("未配置有效的同步适配器。")
	}
	if err != nil {
		return nil, err
	}
	if cfg.Encrypted {
		return NewEncryptedAdapter(adapter, cfg.Passphrase)
	}
	return adapter, nil
}

// ConfigPathForDB returns <runtimeDir>/sync-config.json or "" for in-memory stores.
func ConfigPathForDB(dbPath string) string {
	dir := runtimeinfo.RuntimeDirForDB(dbPath)
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, ConfigFileName)
}

// SaveConfig writes cfg atomically with 0600 permissions inside the 0700 runtime dir.
func SaveConfig(dbPath string, cfg Config) (string, error) {
	dir := runtimeinfo.RuntimeDirForDB(dbPath)
	if dir == "" {
		return "", errors.New("sync config path unavailable for in-memory database")
	}
	if err := ensurePrivateDir(dir); err != nil {
		return "", err
	}
	encoded, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return "", err
	}
	encoded = append(encoded, '\n')

	var suffix [6]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return "", err
	}
	tmpPath := filepath.Join(dir, "."+ConfigFileName+"."+hex.EncodeToString(suffix[:])+".tmp")
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return "", err
	}
	_, writeErr := f.Write(encoded)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if writeErr != nil {
			return "", writeErr
		}
		return "", closeErr
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(tmpPath, 0600); err != nil {
			_ = os.Remove(tmpPath)
			return "", err
		}
	}
	target := filepath.Join(dir, ConfigFileName)
	if err := os.Rename(tmpPath, target); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	return target, nil
}

// LoadConfig reads sync-config.json from the workspace runtime dir.
func LoadConfig(dbPath string) (Config, bool, error) {
	target := ConfigPathForDB(dbPath)
	if target == "" {
		return Config{}, false, nil
	}
	raw, err := os.ReadFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return Config{}, false, nil
	}
	if err != nil {
		return Config{}, false, err
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return Config{}, false, err
	}
	return cfg, true, nil
}

// DeleteConfig removes sync-config.json if present.
func DeleteConfig(dbPath string) error {
	target := ConfigPathForDB(dbPath)
	if target == "" {
		return nil
	}
	err := os.Remove(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
