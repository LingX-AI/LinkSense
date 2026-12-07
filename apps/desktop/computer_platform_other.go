//go:build !darwin

package main

const computerExecutorUnavailable = "COMPUTER_UNAVAILABLE"

// computerTarget is the macOS driver's private window pin. The shared extended
// driver interface keeps the type available to non-Darwin builds, which do not
// install a computer-use executor.
type computerTarget struct {
	BundleID        string
	WindowID        string
	PID             int
	ProcessInstance string
}
