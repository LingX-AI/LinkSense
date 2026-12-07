//go:build darwin

package main

func diagnosticAgentDesktopVersion() string {
	return computerAgentDesktopVersion
}
