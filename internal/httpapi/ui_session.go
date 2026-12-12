package httpapi

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
)

const (
	UISessionEnv    = "WEAVE_UI_SESSION"
	UISessionHeader = "X-Weave-UI-Session"
	tokenLength     = 64
)

// UISession protects the App API independently of Agent grants. The launcher
// supplies both keys in the app URL fragment, which the browser keeps local.
type UISession struct {
	requestKey  string
	resourceKey string
}

func NewUISession(keys string) (UISession, error) {
	if keys == "" {
		var data [64]byte
		if _, err := rand.Read(data[:]); err != nil {
			return UISession{}, err
		}
		keys = hex.EncodeToString(data[:])
	}
	if len(keys) != 2*tokenLength {
		return UISession{}, errors.New("Weave UI session requires two 32-byte keys")
	}
	if _, err := hex.DecodeString(keys); err != nil || keys[:tokenLength] == keys[tokenLength:] {
		return UISession{}, errors.New("invalid Weave UI session")
	}
	return UISession{requestKey: keys[:tokenLength], resourceKey: keys[tokenLength:]}, nil
}

func (s UISession) Fragment() string {
	return "#weave-session=" + s.requestKey + s.resourceKey
}

func matchesKey(expected, supplied string) bool {
	return expected != "" && subtle.ConstantTimeCompare([]byte(expected), []byte(supplied)) == 1
}

func (s UISession) require(next http.Handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !matchesKey(s.requestKey, r.Header.Get(UISessionHeader)) {
			writeError(w, http.StatusUnauthorized, "请在 Weave 窗口内访问本地数据。")
			return
		}
		next.ServeHTTP(w, r)
	}
}

// Images, downloads and EventSource use browser URL APIs without custom headers.
func (s UISession) resource(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if matchesKey(s.resourceKey, r.URL.Query().Get("resourceKey")) {
			next(w, r)
			return
		}
		s.require(next)(w, r)
	}
}
