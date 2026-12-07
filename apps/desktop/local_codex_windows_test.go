//go:build windows

package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsLocalCodexTrustDistinguishesRootCreationFromModification(t *testing.T) {
	for _, test := range []struct {
		name       string
		sddl       string
		volumeRoot bool
		reject     bool
	}{
		{
			name:       "default Windows system drive",
			sddl:       "D:(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FRFX;;;BU)(A;OICIIO;0x1301bf;;;AU)(A;;0x4;;;AU)",
			volumeRoot: true,
		},
		{
			name: "inherit-only permissions on a protected directory",
			sddl: "D:P(A;;FA;;;SY)(A;OICIIO;FA;;;AU)",
		},
		{
			name:   "effective inherited permission on a descendant",
			sddl:   "D:(A;ID;FA;;;AU)",
			reject: true,
		},
		{
			name:   "append bytes to an executable",
			sddl:   "D:(A;;0x4;;;AU)",
			reject: true,
		},
		{
			name:       "delete existing children at the volume root",
			sddl:       "D:(A;;0x44;;;AU)",
			volumeRoot: true,
			reject:     true,
		},
		{
			name:       "change permissions at the volume root",
			sddl:       "D:(A;;WD;;;AU)",
			volumeRoot: true,
			reject:     true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			descriptor, err := windows.SecurityDescriptorFromString(test.sddl)
			if err != nil {
				t.Fatal(err)
			}
			if got := localCodexWindowsDescriptorBroadlyWritable(descriptor, test.volumeRoot); got != test.reject {
				t.Fatalf("ACL reports a broadly writable path = %t, want %t", got, test.reject)
			}
		})
	}
}

func TestWindowsLocalCodexResolvesStandaloneAndNpmShim(t *testing.T) {
	root := t.TempDir()
	standaloneDir := filepath.Join(root, "Programs", "OpenAI", "Codex", "bin")
	npmDir := filepath.Join(root, "npm")
	for _, directory := range []string{
		standaloneDir,
		filepath.Join(npmDir, "node_modules", "@openai", "codex", "bin"),
	} {
		if err := os.MkdirAll(directory, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	standalone := filepath.Join(standaloneDir, "codex.exe")
	if err := os.WriteFile(standalone, []byte("fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	npmShim := filepath.Join(npmDir, "codex.cmd")
	node := filepath.Join(npmDir, "node.exe")
	script := filepath.Join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.js")
	for _, file := range []string{npmShim, node, script} {
		if err := os.WriteFile(file, []byte("fixture"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	executable, err := localCodexCandidate(npmShim, []string{npmDir})
	if err != nil || executable.path != npmShim || executable.commandPath() != node ||
		len(executable.prefixArgs) != 1 || executable.prefixArgs[0] != script {
		t.Fatalf("npm shim = %+v, %v", executable, err)
	}
	executable, err = localCodexCandidate(standalone, []string{standaloneDir})
	if err != nil || executable.commandPath() != standalone || len(executable.prefixArgs) != 0 {
		t.Fatalf("standalone = %+v, %v", executable, err)
	}
}

func TestWindowsLocalCodexEnvironmentKeepsRequiredSystemVariablesAndDropsSecrets(t *testing.T) {
	t.Setenv("SystemRoot", `C:\Windows`)
	t.Setenv("SystemDrive", `C:`)
	t.Setenv("LocalAppData", `C:\Users\Example\AppData\Local`)
	t.Setenv("ComSpec", `C:\Windows\System32\cmd.exe`)
	t.Setenv("PATHEXT", ".COM;.EXE;.BAT;.CMD")
	t.Setenv("OPENAI_API_KEY", "must-not-leak")
	environment := localCodexEnvironment(`C:\Codex`, `C:\Private\CodexHome`)
	values := map[string]string{}
	for _, entry := range environment {
		key, value, ok := strings.Cut(entry, "=")
		if ok {
			values[strings.ToLower(key)] = value
		}
	}
	for _, key := range []string{"systemroot", "systemdrive", "localappdata", "comspec", "pathext", "path", "home", "userprofile", "codex_home"} {
		if values[key] == "" {
			t.Fatalf("missing required Windows environment %q: %v", key, environment)
		}
	}
	if values["openai_api_key"] != "" {
		t.Fatal("inherited provider secret reached Codex")
	}
	args := localCodexLaunchArgs("http://127.0.0.1:1/v1", `C:\Codex`, `C:\Private`, false)
	for _, want := range []string{
		"--strict-config",
		`windows.sandbox="mxc"`,
		`shell_environment_policy.inherit="none"`,
		`shell_environment_policy.set.SystemRoot="C:\\Windows"`,
		`permissions.linksense-local.network.enabled=false`,
	} {
		if !slices.Contains(args, want) {
			t.Errorf("Codex launch missing %q", want)
		}
	}
	offline := localCodexLaunchArgs("http://127.0.0.1:1/v1", `C:\Codex`, `C:\Private`, true)
	if slices.Contains(offline, `windows.sandbox="mxc"`) {
		t.Fatal("read-only history launch required MXC")
	}
}
