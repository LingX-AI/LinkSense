package main

import (
	"os"
	"syscall"

	"golang.org/x/sys/windows"
)

func excludeLocalCodexContentInfo(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Win32FileAttributeData)
	const excluded = windows.FILE_ATTRIBUTE_HIDDEN | windows.FILE_ATTRIBUTE_REPARSE_POINT | windows.FILE_ATTRIBUTE_OFFLINE
	return !ok || stat.FileAttributes&excluded != 0
}
