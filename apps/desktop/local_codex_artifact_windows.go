package main

import (
	"fmt"
	"os"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var queryLocalCodexArtifactFileID = windows.GetFileInformationByHandleEx

var queryLocalCodexArtifactFilesystem = func(handle windows.Handle) (string, error) {
	var name [windows.MAX_PATH + 1]uint16
	err := windows.GetVolumeInformationByHandle(handle, nil, 0, nil, nil, nil, &name[0], uint32(len(name)))
	return windows.UTF16ToString(name[:]), err
}

func localCodexArtifactIdentity(file *os.File, _ os.FileInfo) (string, bool) {
	handle := windows.Handle(file.Fd())
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(handle, &info) != nil || info.NumberOfLinks != 1 ||
		info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return "", false
	}
	var identity struct {
		Volume uint64
		File   [16]byte
	}
	err := queryLocalCodexArtifactFileID(handle, windows.FileIdInfo, (*byte)(unsafe.Pointer(&identity)), uint32(unsafe.Sizeof(identity)))
	switch err {
	case nil:
		return fmt.Sprintf("%d:%x:%d", identity.Volume, identity.File, info.CreationTime.Nanoseconds()), true
	case windows.ERROR_INVALID_PARAMETER, windows.ERROR_NOT_SUPPORTED:
		// FAT volumes provide the legacy identity used by os.SameFile.
		// Their directory-entry IDs can be reused, so allow preview only.
		filesystem, err := queryLocalCodexArtifactFilesystem(handle)
		if err == nil {
			switch strings.ToUpper(filesystem) {
			case "FAT", "FAT32", "EXFAT":
				return "", true
			}
		}
	}
	return "", false
}

func localCodexArtifactParentInfo(path string) (os.FileInfo, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var resolved [4096]uint16
	n, err := windows.GetFinalPathNameByHandle(windows.Handle(file.Fd()), &resolved[0], uint32(len(resolved)), 0)
	if err != nil || n >= uint32(len(resolved)) || !strings.EqualFold(strings.TrimPrefix(windows.UTF16ToString(resolved[:n]), `\\?\`), path) {
		return nil, errLocalCodexArtifact
	}
	return file.Stat()
}

func localCodexArtifactPermissions(file *os.File, _ os.FileInfo) (string, bool) {
	handle := windows.Handle(file.Fd())
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(handle, &info) != nil ||
		info.FileAttributes & ^uint32(windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_ATTRIBUTE_ARCHIVE) != 0 {
		return "", false
	}
	// Replacement would discard extended attributes, including WSL file modes.
	var eaSize uint32
	var status windows.IO_STATUS_BLOCK
	const eaSizeBytes = unsafe.Sizeof(eaSize)
	if err := windows.NtQueryInformationFile(handle, &status, (*byte)(unsafe.Pointer(&eaSize)), uint32(eaSizeBytes), windows.FileEaInformation); err != nil ||
		status.Information != eaSizeBytes || eaSize != 0 {
		return "", false
	}
	// FILE_STREAM_INFO is 8-byte aligned. Preserve only files with a
	// single default data stream, without copying alternate streams.
	var stream struct {
		Next, NameLength uint32
		Size, Allocation uint64
		Name             [7]uint16
	}
	if err := windows.GetFileInformationByHandleEx(handle, windows.FileStreamInfo, (*byte)(unsafe.Pointer(&stream)), uint32(unsafe.Sizeof(stream))); err != nil ||
		stream.Next != 0 || stream.NameLength != 0 && (stream.NameLength != 14 || windows.UTF16ToString(stream.Name[:]) != "::$DATA") {
		return "", false
	}
	security, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.GROUP_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.LABEL_SECURITY_INFORMATION)
	if err != nil {
		return "", false
	}
	permissions := security.String()
	return permissions, permissions != ""
}
