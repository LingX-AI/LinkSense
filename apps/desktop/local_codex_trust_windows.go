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
		parent := filepath.Dir(current)
		descriptor, err := windows.GetNamedSecurityInfo(
			current, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION,
		)
		if err != nil || localCodexWindowsDescriptorBroadlyWritable(descriptor, parent == current) {
			return false
		}
		if parent == current {
			return true
		}
		current = parent
	}
}

func localCodexWindowsDescriptorBroadlyWritable(descriptor *windows.SECURITY_DESCRIPTOR, volumeRoot bool) bool {
	acl, _, err := descriptor.DACL()
	if err != nil || acl == nil {
		return true
	}
	writeMask := localCodexWindowsWriteMask
	if volumeRoot {
		// The standard system drive ACL lets users add subdirectories without modifying existing ones.
		writeMask &^= windows.FILE_APPEND_DATA
	}
	for index := uint32(0); index < uint32(acl.AceCount); index++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if windows.GetAce(acl, index, &ace) != nil || ace == nil {
			return true
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE ||
			ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 ||
			uint32(ace.Mask)&uint32(writeMask) == 0 {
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
