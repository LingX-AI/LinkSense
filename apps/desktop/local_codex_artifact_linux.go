package main

import (
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

func localCodexArtifactIdentity(_ *os.File, info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Nlink != 1 {
		return "", false
	}
	return fmt.Sprintf("%d:%d", stat.Dev, stat.Ino), true
}

func localCodexArtifactParentInfo(path string) (os.FileInfo, error) { return os.Lstat(path) }

func localCodexArtifactPermissions(file *os.File, info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || info.Mode()&^os.ModePerm != 0 || info.Mode().Perm()&0o200 == 0 {
		return "", false
	}
	if length, err := unix.Flistxattr(int(file.Fd()), nil); err != nil || length != 0 {
		return "", false
	}
	return fmt.Sprintf("%d:%d:%o", stat.Uid, stat.Gid, info.Mode().Perm()), true
}
