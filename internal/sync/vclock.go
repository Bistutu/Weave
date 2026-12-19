package sync

import (
	"encoding/json"
	"slices"
	"strings"
)

// MaxVectorClockSize caps the number of peer entries retained in a vector clock.
const MaxVectorClockSize = 20

// VectorClock maps client IDs to monotonically increasing logical counters.
type VectorClock map[string]uint64

// ClockComparison describes the causal relation between two vector clocks.
type ClockComparison int

const (
	ClockEqual ClockComparison = iota
	ClockLessThan
	ClockGreaterThan
	ClockConcurrent
)

func (c ClockComparison) String() string {
	switch c {
	case ClockEqual:
		return "EQUAL"
	case ClockLessThan:
		return "LESS_THAN"
	case ClockGreaterThan:
		return "GREATER_THAN"
	case ClockConcurrent:
		return "CONCURRENT"
	default:
		return "UNKNOWN"
	}
}

// Clone returns an independent copy of vc.
func (vc VectorClock) Clone() VectorClock {
	out := make(VectorClock, len(vc))
	for k, v := range vc {
		if v > 0 {
			out[k] = v
		}
	}
	return out
}

// Increment advances clientID's logical clock by 1 and returns the new value.
func (vc VectorClock) Increment(clientID string) uint64 {
	vc[clientID]++
	return vc[clientID]
}

// Sum returns the sum of all peer counters (useful as a causal depth metric).
func (vc VectorClock) Sum() uint64 {
	var total uint64
	for _, v := range vc {
		total += v
	}
	return total
}

// Compare compares vc against other to determine causal ordering.
// Missing keys are treated as 0.
func (vc VectorClock) Compare(other VectorClock) ClockComparison {
	var aGreater, bGreater bool
	for k, aVal := range vc {
		bVal := other[k]
		if aVal > bVal {
			aGreater = true
		} else if bVal > aVal {
			bGreater = true
		}
		if aGreater && bGreater {
			return ClockConcurrent
		}
	}
	for k, bVal := range other {
		if _, seen := vc[k]; seen {
			continue
		}
		if bVal > 0 {
			bGreater = true
		}
		if aGreater && bGreater {
			return ClockConcurrent
		}
	}
	switch {
	case aGreater:
		return ClockGreaterThan
	case bGreater:
		return ClockLessThan
	default:
		return ClockEqual
	}
}

// Merge returns the component-wise maximum of vc and other.
func (vc VectorClock) Merge(other VectorClock) VectorClock {
	out := vc.Clone()
	for k, v := range other {
		if v > out[k] {
			out[k] = v
		}
	}
	return out
}

// Prune limits vc to at most MaxVectorClockSize entries, always retaining
// preserveClientIDs first and then keeping the most active peers with
// deterministic clientID tie-breaking.
func (vc VectorClock) Prune(preserveClientIDs ...string) VectorClock {
	if len(vc) <= MaxVectorClockSize {
		return vc.Clone()
	}
	type entry struct {
		id  string
		val uint64
	}
	entries := make([]entry, 0, len(vc))
	for id, val := range vc {
		if val > 0 {
			entries = append(entries, entry{id: id, val: val})
		}
	}
	if len(entries) <= MaxVectorClockSize {
		out := make(VectorClock, len(entries))
		for _, e := range entries {
			out[e.id] = e.val
		}
		return out
	}
	slices.SortFunc(entries, func(a, b entry) int {
		if a.val != b.val {
			if a.val > b.val {
				return -1
			}
			return 1
		}
		return strings.Compare(a.id, b.id)
	})
	preserve := make(map[string]bool, len(preserveClientIDs))
	out := make(VectorClock, MaxVectorClockSize)
	for _, id := range preserveClientIDs {
		if id == "" || preserve[id] {
			continue
		}
		preserve[id] = true
		if val, ok := vc[id]; ok && val > 0 && len(out) < MaxVectorClockSize {
			out[id] = val
		}
	}
	for _, e := range entries {
		if len(out) >= MaxVectorClockSize {
			break
		}
		if preserve[e.id] {
			continue
		}
		out[e.id] = e.val
	}
	return out
}

// Encode serializes vc deterministically as compact JSON.
func (vc VectorClock) Encode() string {
	if len(vc) == 0 {
		return "{}"
	}
	raw, err := json.Marshal(vc)
	if err != nil {
		return "{}"
	}
	return string(raw)
}

// ParseVectorClock parses a JSON-encoded VectorClock.
func ParseVectorClock(raw string) (VectorClock, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "{}" {
		return make(VectorClock), nil
	}
	var vc VectorClock
	if err := json.Unmarshal([]byte(trimmed), &vc); err != nil {
		return nil, err
	}
	if vc == nil {
		vc = make(VectorClock)
	}
	return vc, nil
}
