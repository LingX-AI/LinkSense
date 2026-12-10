package main

import (
	"fmt"
	"os"
	"syscall"

	"github.com/ebitengine/purego"
	"golang.org/x/sys/unix"
)

func localCodexArtifactIdentity(_ *os.File, info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Nlink != 1 {
		return "", false
	}
	return fmt.Sprintf("%d:%d:%d:%d", stat.Dev, stat.Ino, stat.Birthtimespec.Sec, stat.Birthtimespec.Nsec), true
}

func localCodexArtifactParentInfo(path string) (os.FileInfo, error) {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW_ANY, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()
	return file.Stat()
}

var localCodexArtifactFgetattrlist = func() func(int32, *[6]uint32, *[6]uint32, uintptr, uintptr) int32 {
	var get func(int32, *[6]uint32, *[6]uint32, uintptr, uintptr) int32
	if symbol, err := purego.Dlsym(purego.RTLD_DEFAULT, "fgetattrlist"); err == nil {
		purego.RegisterFunc(&get, symbol)
	}
	return get
}()

func localCodexArtifactPermissions(file *os.File, info os.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Flags != 0 || info.Mode()&^os.ModePerm != 0 || info.Mode().Perm()&0o200 == 0 {
		return "", false
	}
	fd := int(file.Fd())
	// macOS can attach provenance to new files. The replacement must match it.
	const provenance = "com.apple.provenance"
	var names [len(provenance) + 1]byte
	length, err := unix.Flistxattr(fd, names[:])
	if err != nil || length != 0 && string(names[:]) != provenance+"\x00" {
		return "", false
	}
	var provenanceData [64]byte
	var provenanceSize int
	if length != 0 {
		provenanceSize, err = unix.Fgetxattr(fd, provenance, provenanceData[:])
		if err != nil || provenanceSize < 0 || provenanceSize > len(provenanceData) {
			return "", false
		}
	}
	if localCodexArtifactFgetattrlist == nil {
		return "", false
	}
	// attrlist and the length + attribute_set_t header of the result. A
	// stored ACL may be larger than the header and need not be copied out.
	const returnedAttrs, extendedSecurity, reportFullSize = 0x80000000, 0x00400000, 0x00000004
	attributes := [6]uint32{5, returnedAttrs | extendedSecurity}
	var returned [6]uint32
	if localCodexArtifactFgetattrlist(int32(fd), &attributes, &returned, 24, reportFullSize) != 0 ||
		returned[0] < 24 || returned[1]&returnedAttrs == 0 || returned[1]&extendedSecurity != 0 {
		return "", false
	}
	return fmt.Sprintf("%d:%d:%o:%t:%x", stat.Uid, stat.Gid, info.Mode().Perm(), length != 0, provenanceData[:provenanceSize]), true
}
