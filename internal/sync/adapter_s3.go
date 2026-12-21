package sync

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"sync"
	"time"
)

// S3Options configures a pure-stdlib S3 FileAdapter using AWS Signature V4.
type S3Options struct {
	Endpoint     string
	Region       string
	Bucket       string
	Prefix       string
	AccessKey    string
	SecretKey    string
	UsePathStyle bool
	Client       *http.Client
	Now          func() time.Time
}

// S3Adapter implements FileAdapter over S3-compatible object storage using
// net/http and stdlib AWS SigV4 request signing.
type S3Adapter struct {
	endpoint     *url.URL
	region       string
	bucket       string
	prefix       string
	accessKey    string
	secretKey    string
	usePathStyle bool
	client       *http.Client
	now          func() time.Time

	signMu       sync.Mutex
	cachedDate   string
	cachedSignK  []byte
}

// NewS3Adapter validates options and constructs an S3Adapter.
func NewS3Adapter(opts S3Options) (*S3Adapter, error) {
	ep := strings.TrimSpace(opts.Endpoint)
	if ep == "" {
		return nil, errors.New("S3 endpoint is required")
	}
	u, err := url.Parse(ep)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("S3 endpoint must be a valid http or https URL")
	}
	u.Path = strings.TrimRight(u.Path, "/")
	bucket := strings.TrimSpace(opts.Bucket)
	if bucket == "" || strings.ContainsAny(bucket, "/\\ \t\r\n") {
		return nil, errors.New("valid S3 bucket name is required")
	}
	if strings.TrimSpace(opts.AccessKey) == "" || strings.TrimSpace(opts.SecretKey) == "" {
		return nil, errors.New("S3 accessKey and secretKey are required")
	}
	region := strings.TrimSpace(opts.Region)
	if region == "" {
		region = "us-east-1"
	}
	prefix := strings.Trim(strings.TrimSpace(opts.Prefix), "/")
	if prefix != "" {
		cleaned, err := cleanRelativePath(prefix)
		if err != nil {
			return nil, fmt.Errorf("invalid S3 prefix: %w", err)
		}
		prefix = cleaned
	}
	client := opts.Client
	if client == nil {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &S3Adapter{
		endpoint:     u,
		region:       region,
		bucket:       bucket,
		prefix:       prefix,
		accessKey:    opts.AccessKey,
		secretKey:    opts.SecretKey,
		usePathStyle: opts.UsePathStyle,
		client:       client,
		now:          nowFn,
	}, nil
}

func (a *S3Adapter) signingKey(dateStamp string) []byte {
	a.signMu.Lock()
	defer a.signMu.Unlock()
	if a.cachedDate == dateStamp && len(a.cachedSignK) > 0 {
		return a.cachedSignK
	}
	kDate := hmacSHA256([]byte("AWS4"+a.secretKey), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte(a.region))
	kService := hmacSHA256(kRegion, []byte("s3"))
	kSigning := hmacSHA256(kService, []byte("aws4_request"))
	a.cachedDate = dateStamp
	a.cachedSignK = kSigning
	return kSigning
}

func (a *S3Adapter) objectURL(relPath string) (*url.URL, error) {
	cleaned, err := cleanRelativePath(relPath)
	if err != nil {
		return nil, err
	}
	key := cleaned
	if a.prefix != "" {
		key = a.prefix + "/" + cleaned
	}
	u := *a.endpoint
	if a.usePathStyle {
		u.Path = path.Join(u.Path, a.bucket, key)
	} else {
		u.Host = a.bucket + "." + u.Host
		u.Path = path.Join(u.Path, key)
	}
	if !strings.HasPrefix(u.Path, "/") {
		u.Path = "/" + u.Path
	}
	return &u, nil
}

// signAWSV4 applies AWS Signature Version 4 signing to req using Go stdlib.
func (a *S3Adapter) signAWSV4(req *http.Request, payloadHash string, ts time.Time) {
	utc := ts.UTC()
	amzDate := utc.Format("20060102T150405Z")
	dateStamp := utc.Format("20060102")

	req.Header.Set("Host", req.URL.Host)
	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)

	canonicalHeadersMap := map[string]string{
		"host":                 strings.TrimSpace(req.URL.Host),
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	headerNames := make([]string, 0, len(canonicalHeadersMap))
	for k := range canonicalHeadersMap {
		headerNames = append(headerNames, k)
	}
	sort.Strings(headerNames)

	var canonicalHeaders strings.Builder
	for _, k := range headerNames {
		canonicalHeaders.WriteString(k)
		canonicalHeaders.WriteByte(':')
		canonicalHeaders.WriteString(canonicalHeadersMap[k])
		canonicalHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(headerNames, ";")

	canonicalURI := awsEscapePath(req.URL.Path)
	canonicalQuery := awsCanonicalQuery(req.URL.Query())
	canonicalRequest := strings.Join([]string{
		req.Method,
		canonicalURI,
		canonicalQuery,
		canonicalHeaders.String(),
		signedHeaders,
		payloadHash,
	}, "\n")

	reqHash := sha256.Sum256([]byte(canonicalRequest))
	scope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, a.region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		hex.EncodeToString(reqHash[:]),
	}, "\n")

	kSigning := a.signingKey(dateStamp)
	signature := hex.EncodeToString(hmacSHA256(kSigning, []byte(stringToSign)))

	authHeader := fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		a.accessKey, scope, signedHeaders, signature)
	req.Header.Set("Authorization", authHeader)
}

func hmacSHA256(key, data []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(data)
	return mac.Sum(nil)
}

func awsEscapePath(p string) string {
	if p == "" {
		return "/"
	}
	segments := strings.Split(p, "/")
	for i, seg := range segments {
		segments[i] = awsURIEncode(seg)
	}
	return strings.Join(segments, "/")
}

func awsURIEncode(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func awsCanonicalQuery(vals url.Values) string {
	if len(vals) == 0 {
		return ""
	}
	pairs := make([]string, 0, len(vals))
	for k, list := range vals {
		ek := awsURIEncode(k)
		for _, v := range list {
			pairs = append(pairs, ek+"="+awsURIEncode(v))
		}
	}
	sort.Strings(pairs)
	return strings.Join(pairs, "&")
}

// EnsureDir is a no-op for flat S3 object keyspaces.
func (a *S3Adapter) EnsureDir(ctx context.Context, relPath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if relPath != "" && relPath != "." {
		_, err := cleanRelativePath(relPath)
		return err
	}
	return nil
}

// ReadFile fetches relPath via SigV4-signed GET.
func (a *S3Adapter) ReadFile(ctx context.Context, relPath string) ([]byte, error) {
	u, err := a.objectURL(relPath)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	emptyHash := sha256.Sum256(nil)
	a.signAWSV4(req, hex.EncodeToString(emptyHash[:]), a.now())
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		drainBody(resp.Body)
		return nil, ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		drainBody(resp.Body)
		return nil, fmt.Errorf("s3 GET %s: status %d", u.Path, resp.StatusCode)
	}
	return readBounded(resp.Body, maxSyncReadBytes, "s3 GET "+relPath)
}

// WriteFile uploads relPath via SigV4-signed PUT.
func (a *S3Adapter) WriteFile(ctx context.Context, relPath string, data []byte) error {
	u, err := a.objectURL(relPath)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.String(), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	sum := sha256.Sum256(data)
	a.signAWSV4(req, hex.EncodeToString(sum[:]), a.now())
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("s3 PUT %s: status %d", u.Path, resp.StatusCode)
	}
	return nil
}

// DeleteFile removes relPath via SigV4-signed DELETE.
func (a *S3Adapter) DeleteFile(ctx context.Context, relPath string) error {
	u, err := a.objectURL(relPath)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, u.String(), nil)
	if err != nil {
		return err
	}
	emptyHash := sha256.Sum256(nil)
	a.signAWSV4(req, hex.EncodeToString(emptyHash[:]), a.now())
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode == http.StatusNotFound || (resp.StatusCode >= 200 && resp.StatusCode < 300) {
		return nil
	}
	return fmt.Errorf("s3 DELETE %s: status %d", u.Path, resp.StatusCode)
}
