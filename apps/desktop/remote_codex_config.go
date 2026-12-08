package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

func (c *localCodexClient) checkRemoteCodexConfig(ctx context.Context, home string) error {
	var result struct {
		Layers []struct {
			Name   struct{ Type, File string }
			Config map[string]json.RawMessage
		}
	}
	if !validLocalCodexPath(home) ||
		c.call(ctx, "config/read", map[string]bool{"includeLayers": true}, &result) != nil {
		return errDesktopRemoteUnavailable
	}
	// Managed requirements can add native exec rules even when no rules files exist.
	var managed struct{ Requirements json.RawMessage }
	if c.call(ctx, "configRequirements/read", nil, &managed) != nil || string(managed.Requirements) != "null" {
		return errDesktopRemoteUnavailable
	}
	// Native `never` denies approvals but previously trusted prefix rules can run outside the sandbox.
	folders := map[string]bool{home: true}
	system, flags := false, false
	for _, layer := range result.Layers {
		switch layer.Name.Type {
		case "packagedDefaults":
			if layer.Name.File == "" {
				continue
			}
		case "sessionFlags":
			flags = true
			continue
		case "system", "user":
			system = system || layer.Name.Type == "system"
			for key := range layer.Config {
				// Remote thread admission pins all workspace ancestors as untrusted.
				if key != "projects" {
					return errDesktopRemoteUnavailable
				}
			}
		default:
			return errDesktopRemoteUnavailable
		}
		if !validLocalCodexPath(layer.Name.File) {
			return errDesktopRemoteUnavailable
		}
		folders[filepath.Dir(layer.Name.File)] = true
	}
	if !system || !flags {
		return errDesktopRemoteUnavailable
	}
	for folder := range folders {
		rules, err := os.ReadDir(filepath.Join(folder, "rules"))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return errDesktopRemoteUnavailable
		}
		for _, rule := range rules {
			if filepath.Ext(rule.Name()) == ".rules" {
				return errDesktopRemoteUnavailable
			}
		}
	}
	return nil
}
