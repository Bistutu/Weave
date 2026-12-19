//go:build windows

package theme

import (
	"encoding/binary"
	"syscall"
)

// SystemDark reads Windows' AppsUseLightTheme registry DWORD for the current user.
func SystemDark() bool {
	subkey, err := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`)
	if err != nil {
		return false
	}
	var handle syscall.Handle
	if err := syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, subkey, 0, syscall.KEY_QUERY_VALUE, &handle); err != nil {
		return false
	}
	defer syscall.RegCloseKey(handle)

	valueName, err := syscall.UTF16PtrFromString("AppsUseLightTheme")
	if err != nil {
		return false
	}
	var valueType uint32
	var buf [4]byte
	size := uint32(len(buf))
	if err := syscall.RegQueryValueEx(handle, valueName, nil, &valueType, &buf[0], &size); err != nil {
		return false
	}
	if valueType != syscall.REG_DWORD || size != 4 {
		return false
	}
	return isWindowsAppsUseLightThemeDark(binary.LittleEndian.Uint32(buf[:]), true)
}
