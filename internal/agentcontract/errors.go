package agentcontract

import (
	"maps"
	"net/http"
	"slices"
	"strings"
)

// ErrorCode is the canonical machine-readable error code shared across the
// local HTTP API and MCP tool execution errors.
type ErrorCode string

const (
	ErrInvalidInput           ErrorCode = "invalid_input"
	ErrUnauthorized           ErrorCode = "unauthorized"
	ErrForbidden              ErrorCode = "forbidden"
	ErrScopeDisabled          ErrorCode = "scope_disabled"
	ErrNotFound               ErrorCode = "not_found"
	ErrVersionConflict        ErrorCode = "version_conflict"
	ErrLeaseConflict          ErrorCode = "lease_conflict"
	ErrLeaseOwnershipMismatch ErrorCode = "lease_ownership_mismatch"
	ErrInvalidRunState        ErrorCode = "invalid_run_state"
	ErrIdempotencyConflict    ErrorCode = "idempotency_conflict"
	ErrPayloadTooLarge        ErrorCode = "payload_too_large"
	ErrUnsupportedMediaType   ErrorCode = "unsupported_media_type"
	ErrInstanceUnavailable    ErrorCode = "instance_unavailable"
	ErrInternalError          ErrorCode = "internal_error"
)

// ErrorSpec describes the contract metadata for one ErrorCode.
type ErrorSpec struct {
	Code         ErrorCode `json:"code"`
	HTTPStatus   int       `json:"httpStatus"`
	Retryable    bool      `json:"retryable"`
	RecoveryHint string    `json:"recoveryHint"`
	Description  string    `json:"description"`
}

// APIError is the unified error envelope returned by the HTTP API and embedded
// in structured MCP tool errors while preserving the legacy "error" field.
type APIError struct {
	ErrorMessage string         `json:"error"`
	Code         ErrorCode      `json:"code"`
	Status       int            `json:"status,omitempty"`
	Retryable    bool           `json:"retryable"`
	RecoveryHint string         `json:"recoveryHint,omitempty"`
	Details      map[string]any `json:"details,omitempty"`
}

// Error implements the error interface.
func (e APIError) Error() string {
	if e.ErrorMessage != "" {
		return e.ErrorMessage
	}
	if spec, ok := LookupErrorSpec(e.Code); ok {
		return spec.Description
	}
	return string(e.Code)
}

var errorSpecs = []ErrorSpec{
	{
		Code:         ErrInvalidInput,
		HTTPStatus:   http.StatusUnprocessableEntity,
		Retryable:    false,
		RecoveryHint: "Correct the rejected field values to satisfy the tool schema and limits, then retry.",
		Description:  "Request parameters or body failed validation.",
	},
	{
		Code:         ErrUnauthorized,
		HTTPStatus:   http.StatusUnauthorized,
		Retryable:    false,
		RecoveryHint: "Reload or rotate WEAVE_AGENT_TOKEN from the local Weave grant file and retry.",
		Description:  "Missing or invalid agent bearer token.",
	},
	{
		Code:         ErrForbidden,
		HTTPStatus:   http.StatusForbidden,
		Retryable:    false,
		RecoveryHint: "Send requests to the exact loopback Host and Origin expected by the running Weave instance.",
		Description:  "Request rejected by Host, Origin, or authorization checks.",
	},
	{
		Code:         ErrScopeDisabled,
		HTTPStatus:   http.StatusForbidden,
		Retryable:    false,
		RecoveryHint: "Enable the required write, image, or project scope in Weave MCP settings before retrying.",
		Description:  "The current agent grant does not enable this capability.",
	},
	{
		Code:         ErrNotFound,
		HTTPStatus:   http.StatusNotFound,
		Retryable:    false,
		RecoveryHint: "Refresh projects or search tasks to obtain a valid ID within the approved project allowlist.",
		Description:  "The requested project, task, run, or resource was not found or is outside the approved scope.",
	},
	{
		Code:         ErrVersionConflict,
		HTTPStatus:   http.StatusConflict,
		Retryable:    true,
		RecoveryHint: "Read the latest task state with weave_get_task, reconcile changes, and retry with the new version.",
		Description:  "Optimistic concurrency version check failed because the record changed.",
	},
	{
		Code:         ErrLeaseConflict,
		HTTPStatus:   http.StatusConflict,
		Retryable:    true,
		RecoveryHint: "Select another ready leaf from weave_ready_leaves or wait until the active lease expires or is released.",
		Description:  "Another active run currently holds the task lease.",
	},
	{
		Code:         ErrLeaseOwnershipMismatch,
		HTTPStatus:   http.StatusForbidden,
		Retryable:    false,
		RecoveryHint: "Provide the matching sessionId for the run you claimed, or release and reclaim only if permitted.",
		Description:  "Caller sessionId does not match the owner of the active task run lease.",
	},
	{
		Code:         ErrInvalidRunState,
		HTTPStatus:   http.StatusConflict,
		Retryable:    false,
		RecoveryHint: "Inspect task runs with weave_get_task or weave_list_runs; terminal runs cannot be modified or resubmitted.",
		Description:  "The requested transition is not allowed for the run's current status.",
	},
	{
		Code:         ErrIdempotencyConflict,
		HTTPStatus:   http.StatusConflict,
		Retryable:    false,
		RecoveryHint: "Generate a fresh UUID requestId for a different payload, or resend the original payload for safe replay.",
		Description:  "The supplied requestId was already used with a different request payload.",
	},
	{
		Code:         ErrPayloadTooLarge,
		HTTPStatus:   http.StatusRequestEntityTooLarge,
		Retryable:    false,
		RecoveryHint: "Reduce request size below the endpoint limit (512 KiB JSON or 10 MiB raw image) and retry.",
		Description:  "Request body exceeded the maximum allowed size.",
	},
	{
		Code:         ErrUnsupportedMediaType,
		HTTPStatus:   http.StatusUnsupportedMediaType,
		Retryable:    false,
		RecoveryHint: "Set Content-Type to application/json and submit PNG, JPEG, WebP, or GIF bytes for image uploads.",
		Description:  "Request Content-Type or encoded image format is not supported.",
	},
	{
		Code:         ErrInstanceUnavailable,
		HTTPStatus:   http.StatusServiceUnavailable,
		Retryable:    true,
		RecoveryHint: "Ensure the Weave desktop backend is running and its runtime.json port is reachable, then retry.",
		Description:  "The local Weave backend instance is unreachable or temporarily unavailable.",
	},
	{
		Code:         ErrInternalError,
		HTTPStatus:   http.StatusInternalServerError,
		Retryable:    true,
		RecoveryHint: "Retry the request once; if it persists, inspect local Weave stderr diagnostics.",
		Description:  "An unexpected internal error occurred.",
	},
}

var errorSpecByCode = func() map[ErrorCode]ErrorSpec {
	m := make(map[ErrorCode]ErrorSpec, len(errorSpecs))
	for _, spec := range errorSpecs {
		m[spec.Code] = spec
	}
	return m
}()

// ErrorSpecs returns all canonical error specifications in deterministic order.
func ErrorSpecs() []ErrorSpec {
	return slices.Clone(errorSpecs)
}

// LookupErrorSpec looks up the specification for code.
func LookupErrorSpec(code ErrorCode) (ErrorSpec, bool) {
	spec, ok := errorSpecByCode[code]
	return spec, ok
}

// NewAPIError constructs an APIError populated from the canonical ErrorSpec
// taxonomy. Unknown codes fall back to ErrInternalError metadata.
func NewAPIError(code ErrorCode, message string, details map[string]any) APIError {
	spec, ok := LookupErrorSpec(code)
	if !ok {
		spec = errorSpecByCode[ErrInternalError]
		code = ErrInternalError
	}
	msg := message
	if strings.TrimSpace(msg) == "" {
		msg = spec.Description
	}
	var clonedDetails map[string]any
	if len(details) > 0 {
		clonedDetails = maps.Clone(details)
	}
	return APIError{
		ErrorMessage: msg,
		Code:         code,
		Status:       spec.HTTPStatus,
		Retryable:    spec.Retryable,
		RecoveryHint: spec.RecoveryHint,
		Details:      clonedDetails,
	}
}
