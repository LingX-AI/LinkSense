package main

import (
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func excludeLocalCodexContentInfo(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return !ok || stat.Flags&unix.UF_HIDDEN != 0
}
