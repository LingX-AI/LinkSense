//go:build !darwin

package main

func diagnosticComputerAvailable(*Desktop) bool {
	return false
}

func diagnosticAgentDesktopVersion() string {
	return ""
}
