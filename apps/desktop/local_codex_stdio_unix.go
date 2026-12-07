//go:build darwin || linux

package main

import "os"

func localCodexStdioPipe(parentWrites bool) (parent, child *os.File, err error) {
	reader, writer, err := os.Pipe()
	if parentWrites {
		return writer, reader, err
	}
	return reader, writer, err
}
