package main

import (
	"crypto/rand"
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func localCodexStdioPipe(parentWrites bool) (parent, child *os.File, err error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, nil, err
	}
	descriptor, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;" + user.User.Sid.String() + ")")
	if err != nil {
		return nil, nil, err
	}
	attributes := windows.SecurityAttributes{SecurityDescriptor: descriptor}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	name := `\\.\pipe\LinkSense-Codex-` + rand.Text()
	path, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, nil, err
	}

	// Only the parent needs overlapped I/O for Go deadlines and cancellation.
	readFlags := uint32(windows.PIPE_ACCESS_INBOUND | windows.FILE_FLAG_FIRST_PIPE_INSTANCE)
	writeFlags := uint32(windows.SECURITY_SQOS_PRESENT | windows.SECURITY_ANONYMOUS)
	if parentWrites {
		writeFlags |= windows.FILE_FLAG_OVERLAPPED
	} else {
		readFlags |= windows.FILE_FLAG_OVERLAPPED
	}
	const bufferSize = 64 << 10
	readHandle, err := windows.CreateNamedPipe(path, readFlags, windows.PIPE_REJECT_REMOTE_CLIENTS,
		1, bufferSize, bufferSize, 0, &attributes)
	if err != nil {
		return nil, nil, err
	}
	// Opening the write end connects the single byte-mode instance.
	writeHandle, err := windows.CreateFile(path, windows.GENERIC_WRITE|windows.FILE_READ_ATTRIBUTES,
		0, nil, windows.OPEN_EXISTING, writeFlags, 0)
	if err != nil {
		_ = windows.CloseHandle(readHandle)
		return nil, nil, err
	}
	parent, child = os.NewFile(uintptr(readHandle), name), os.NewFile(uintptr(writeHandle), name)
	if parentWrites {
		parent, child = child, parent
	}
	if err := parent.SetDeadline(time.Time{}); err != nil {
		_ = parent.Close()
		_ = child.Close()
		return nil, nil, err
	}
	return parent, child, nil
}
