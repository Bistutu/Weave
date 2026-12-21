package agent

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"parallel/internal/agentcontract"
)

func TestCallRawRejectsOversizedResponseInsteadOfTruncating(t *testing.T) {
	ctx := context.Background()
	maxBytes := agentcontract.DefaultLimits().MaxMCPResponseBytes
	oversized := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		// Write maxBytes + 2 bytes in chunks to avoid allocating a single giant string.
		chunk := make([]byte, 1<<20)
		for i := range chunk {
			chunk[i] = 'a'
		}
		_, _ = w.Write([]byte(`"`))
		for range maxBytes >> 20 {
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
		_, _ = w.Write([]byte(`"`))
	}))
	defer oversized.Close()

	api := &client{base: oversized.URL, token: strings.Repeat("a", 64), http: oversized.Client()}
	_, err := callRaw(ctx, api, http.MethodGet, "/tasks/1/images", nil)
	var apiErr agentcontract.APIError
	if !errors.As(err, &apiErr) || apiErr.Code != agentcontract.ErrPayloadTooLarge {
		t.Fatalf("expected structured ErrPayloadTooLarge error, got %v", err)
	}
}

func TestCallRawHandlesPayloadAbove16MiB(t *testing.T) {
	ctx := context.Background()
	const payloadLen = 18 << 20
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":"`))
		chunk := make([]byte, 1<<20)
		for i := range chunk {
			chunk[i] = 'b'
		}
		for range 18 {
			_, _ = w.Write(chunk)
		}
		_, _ = w.Write([]byte(`"}`))
	}))
	defer srv.Close()

	api := &client{base: srv.URL, token: strings.Repeat("a", 64), http: srv.Client()}
	raw, err := callRaw(ctx, api, http.MethodGet, "/tasks/1/images", nil)
	if err != nil {
		t.Fatalf("expected >16 MiB response to succeed, got %v", err)
	}
	if len(raw) < payloadLen {
		t.Fatalf("response truncated: len=%d", len(raw))
	}
}
