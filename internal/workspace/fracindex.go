package workspace

import (
	"errors"
	"fmt"
	"strings"
)

// base62Digits is ordered in strictly ascending ASCII byte order so standard
// lexicographical string comparisons (<, >) match fractional order.
const base62Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

var (
	errInvalidSortKey = errors.New("invalid fractional sort key")
	smallestIntKey    = "A" + strings.Repeat(string(base62Digits[0]), 26)
)

func digitIndex(b byte) int {
	switch {
	case b >= '0' && b <= '9':
		return int(b - '0')
	case b >= 'A' && b <= 'Z':
		return int(b-'A') + 10
	case b >= 'a' && b <= 'z':
		return int(b-'a') + 36
	default:
		return -1
	}
}

func sortKeyIntegerLength(head byte) (int, error) {
	if head >= 'a' && head <= 'z' {
		return int(head-'a') + 2, nil
	}
	if head >= 'A' && head <= 'Z' {
		return int('Z'-head) + 2, nil
	}
	return 0, fmt.Errorf("%w: invalid head %q", errInvalidSortKey, head)
}

func sortKeyIntegerPart(key string) (string, error) {
	if len(key) == 0 {
		return "", errInvalidSortKey
	}
	n, err := sortKeyIntegerLength(key[0])
	if err != nil {
		return "", err
	}
	if n > len(key) {
		return "", fmt.Errorf("%w: truncated integer part %q", errInvalidSortKey, key)
	}
	return key[:n], nil
}

// ValidateSortKey verifies that key is a well-formed Base-62 fractional index.
func ValidateSortKey(key string) error {
	if key == "" || key == smallestIntKey {
		return fmt.Errorf("%w: %q", errInvalidSortKey, key)
	}
	for i := 0; i < len(key); i++ {
		if digitIndex(key[i]) < 0 {
			return fmt.Errorf("%w: invalid digit in %q", errInvalidSortKey, key)
		}
	}
	intPart, err := sortKeyIntegerPart(key)
	if err != nil {
		return err
	}
	frac := key[len(intPart):]
	if len(frac) > 0 && frac[len(frac)-1] == base62Digits[0] {
		return fmt.Errorf("%w: trailing zero in %q", errInvalidSortKey, key)
	}
	return nil
}

func incrementSortInt(x string) (string, bool, error) {
	n, err := sortKeyIntegerLength(x[0])
	if err != nil || len(x) != n {
		return "", false, errInvalidSortKey
	}
	head := x[0]
	digs := []byte(x[1:])
	carry := true
	for i := len(digs) - 1; carry && i >= 0; i-- {
		d := digitIndex(digs[i]) + 1
		if d == len(base62Digits) {
			digs[i] = base62Digits[0]
		} else {
			digs[i] = base62Digits[d]
			carry = false
		}
	}
	if !carry {
		return string(head) + string(digs), true, nil
	}
	if head == 'Z' {
		return "a" + string(base62Digits[0]), true, nil
	}
	if head == 'z' {
		return "", false, nil
	}
	nextHead := head + 1
	if nextHead > 'a' {
		digs = append(digs, base62Digits[0])
	} else if len(digs) > 0 {
		digs = digs[:len(digs)-1]
	}
	return string(nextHead) + string(digs), true, nil
}

func decrementSortInt(x string) (string, bool, error) {
	n, err := sortKeyIntegerLength(x[0])
	if err != nil || len(x) != n {
		return "", false, errInvalidSortKey
	}
	head := x[0]
	digs := []byte(x[1:])
	borrow := true
	for i := len(digs) - 1; borrow && i >= 0; i-- {
		d := digitIndex(digs[i]) - 1
		if d < 0 {
			digs[i] = base62Digits[len(base62Digits)-1]
		} else {
			digs[i] = base62Digits[d]
			borrow = false
		}
	}
	if !borrow {
		return string(head) + string(digs), true, nil
	}
	if head == 'a' {
		return "Z" + string(base62Digits[len(base62Digits)-1]), true, nil
	}
	if head == 'A' {
		return "", false, nil
	}
	prevHead := head - 1
	if prevHead < 'Z' {
		digs = append(digs, base62Digits[len(base62Digits)-1])
	} else if len(digs) > 0 {
		digs = digs[:len(digs)-1]
	}
	return string(prevHead) + string(digs), true, nil
}

func fracMidpoint(a string, b string, hasB bool) (string, error) {
	zero := base62Digits[0]
	if hasB && a >= b {
		return "", fmt.Errorf("%w: %q >= %q", errInvalidSortKey, a, b)
	}
	if (len(a) > 0 && a[len(a)-1] == zero) || (hasB && len(b) > 0 && b[len(b)-1] == zero) {
		return "", fmt.Errorf("%w: trailing zero", errInvalidSortKey)
	}
	if hasB {
		n := 0
		for n < len(b) {
			ca := zero
			if n < len(a) {
				ca = a[n]
			}
			if ca != b[n] {
				break
			}
			n++
		}
		if n > 0 {
			aRest := ""
			if n < len(a) {
				aRest = a[n:]
			}
			sub, err := fracMidpoint(aRest, b[n:], true)
			if err != nil {
				return "", err
			}
			return b[:n] + sub, nil
		}
	}
	digitA := 0
	if len(a) > 0 {
		digitA = digitIndex(a[0])
	}
	digitB := len(base62Digits)
	if hasB && len(b) > 0 {
		digitB = digitIndex(b[0])
	}
	if digitB-digitA > 1 {
		mid := (digitA + digitB + 1) / 2
		return string(base62Digits[mid]), nil
	}
	if hasB && len(b) > 1 {
		return b[:1], nil
	}
	aRest := ""
	if len(a) > 1 {
		aRest = a[1:]
	}
	sub, err := fracMidpoint(aRest, "", false)
	if err != nil {
		return "", err
	}
	return string(base62Digits[digitA]) + sub, nil
}

// GenerateSortKeyBetween returns a Base-62 fractional sort key strictly between
// a and b. An empty string denotes an open start (a == "") or open end (b == "").
func GenerateSortKeyBetween(a, b string) (string, error) {
	if a != "" {
		if err := ValidateSortKey(a); err != nil {
			return "", err
		}
	}
	if b != "" {
		if err := ValidateSortKey(b); err != nil {
			return "", err
		}
	}
	if a != "" && b != "" && a >= b {
		return "", fmt.Errorf("%w: %q >= %q", errInvalidSortKey, a, b)
	}
	if a == "" {
		if b == "" {
			return "a0", nil
		}
		ib, err := sortKeyIntegerPart(b)
		if err != nil {
			return "", err
		}
		fb := b[len(ib):]
		if ib == smallestIntKey {
			mid, err := fracMidpoint("", fb, true)
			if err != nil {
				return "", err
			}
			return ib + mid, nil
		}
		if ib < b {
			return ib, nil
		}
		dec, ok, err := decrementSortInt(ib)
		if err != nil {
			return "", err
		}
		if !ok {
			return "", fmt.Errorf("%w: cannot decrement below %q", errInvalidSortKey, ib)
		}
		return dec, nil
	}
	if b == "" {
		ia, err := sortKeyIntegerPart(a)
		if err != nil {
			return "", err
		}
		fa := a[len(ia):]
		inc, ok, err := incrementSortInt(ia)
		if err != nil {
			return "", err
		}
		if !ok {
			mid, err := fracMidpoint(fa, "", false)
			if err != nil {
				return "", err
			}
			return ia + mid, nil
		}
		return inc, nil
	}
	ia, err := sortKeyIntegerPart(a)
	if err != nil {
		return "", err
	}
	fa := a[len(ia):]
	ib, err := sortKeyIntegerPart(b)
	if err != nil {
		return "", err
	}
	fb := b[len(ib):]
	if ia == ib {
		mid, err := fracMidpoint(fa, fb, true)
		if err != nil {
			return "", err
		}
		return ia + mid, nil
	}
	inc, ok, err := incrementSortInt(ia)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("%w: cannot increment past %q", errInvalidSortKey, ia)
	}
	if inc < b {
		return inc, nil
	}
	mid, err := fracMidpoint(fa, "", false)
	if err != nil {
		return "", err
	}
	return ia + mid, nil
}

// GenerateNSortKeysBetween generates n distinct, strictly ascending sort keys
// between a and b.
func GenerateNSortKeysBetween(a, b string, n int) ([]string, error) {
	if n <= 0 {
		return nil, nil
	}
	if n == 1 {
		k, err := GenerateSortKeyBetween(a, b)
		if err != nil {
			return nil, err
		}
		return []string{k}, nil
	}
	if b == "" {
		cur, err := GenerateSortKeyBetween(a, "")
		if err != nil {
			return nil, err
		}
		out := make([]string, 0, n)
		out = append(out, cur)
		for i := 1; i < n; i++ {
			cur, err = GenerateSortKeyBetween(cur, "")
			if err != nil {
				return nil, err
			}
			out = append(out, cur)
		}
		return out, nil
	}
	if a == "" {
		cur, err := GenerateSortKeyBetween("", b)
		if err != nil {
			return nil, err
		}
		out := make([]string, n)
		out[n-1] = cur
		for i := n - 2; i >= 0; i-- {
			cur, err = GenerateSortKeyBetween("", cur)
			if err != nil {
				return nil, err
			}
			out[i] = cur
		}
		return out, nil
	}
	mid := n / 2
	c, err := GenerateSortKeyBetween(a, b)
	if err != nil {
		return nil, err
	}
	left, err := GenerateNSortKeysBetween(a, c, mid)
	if err != nil {
		return nil, err
	}
	right, err := GenerateNSortKeysBetween(c, b, n-mid-1)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, n)
	out = append(out, left...)
	out = append(out, c)
	out = append(out, right...)
	return out, nil
}
