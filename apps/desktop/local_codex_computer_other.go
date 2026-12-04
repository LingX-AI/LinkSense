//go:build !darwin

package main

type localCodexComputerPlatform struct{}

func (d *Desktop) newLocalCodexComputer(*desktopLocalCodexRun) *localCodexComputer { return nil }
func (d *Desktop) emergencyStopLocalCodexComputer(string)                          {}
