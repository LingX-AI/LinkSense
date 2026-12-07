//go:build windows

package main

import (
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

const localCodexWindowsWriteMask = windows.GENERIC_ALL | windows.GENERIC_WRITE |
	windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_EA |
	windows.FILE_WRITE_ATTRIBUTES | windows.ACCESS_MASK(0x40) |
	windows.DELETE | windows.WRITE_DAC | windows.WRITE_OWNER

func localCodexPathTrusted(path string) bool {
	for current := filepath.Clean(path); ; {
		if localCodexWindowsPathBroadlyWritable(current) {
			return false
		}
		parent := filepath.Dir(current)
		if parent == current {
			return true
		}
		current = parent
	}
}

func localCodexWindowsPathBroadlyWritable(path string) bool {
	descriptor, err := windows.GetNamedSecurityInfo(
		path,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION,
	)
	if err != nil {
		return true
	}
	acl, _, err := descriptor.DACL()
	if err != nil || acl == nil {
		return true
	}
	for index := uint32(0); index < uint32(acl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, index, &ace) != nil || ace == nil ||
			ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE ||
			uint32(ace.Mask)&uint32(localCodexWindowsWriteMask) == 0 {
			continue
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if sid.IsWellKnown(windows.WinWorldSid) ||
			sid.IsWellKnown(windows.WinAuthenticatedUserSid) ||
			sid.IsWellKnown(windows.WinBuiltinUsersSid) {
			return true
		}
	}
	return false
}
