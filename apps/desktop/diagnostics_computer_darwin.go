//go:build darwin

package main

func diagnosticComputerAvailable(desktop *Desktop) bool {
	return desktopComputerDriverEligible(desktop)
}

func diagnosticAgentDesktopVersion() string {
	return computerAgentDesktopVersion
}
