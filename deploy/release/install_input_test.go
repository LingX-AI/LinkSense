package main

import (
	"strings"
	"testing"
)

func TestInstallPort(t *testing.T) {
	for raw, want := range map[string]int{"": 0, "1": 1, "18081": 18081, "65535": 65535} {
		if got, ok := installPort(raw); !ok || got != want {
			t.Errorf("installPort(%q) = %d, %t", raw, got, ok)
		}
	}
	for _, raw := range []string{"0", "-1", "+1234", "0123", " 23", "443 ", "42\n", "65536", "999999999999999999999", "80/tcp"} {
		if _, ok := installPort(raw); ok {
			t.Errorf("accepted port %q", raw)
		}
	}
}

func TestInstallOrigin(t *testing.T) {
	for _, raw := range []string{"", "http://localhost", "http://localhost:18081/", "https://A-1.example.test",
		"http://192.0.2.2:1", "https://[::1]/", "http://[2001:db8::2]:65535", "https://" + strings.Repeat("a", 63) + ".test"} {
		if got, ok := installOrigin(raw); !ok || got != strings.TrimSuffix(raw, "/") {
			t.Errorf("installOrigin(%q) = %q, %t", raw, got, ok)
		}
	}
	for _, raw := range []string{
		"/", "https://", "localhost:80", "file:///tmp", "https://user@host", "https://a:b@host",
		"http://host//", "http://host/path", "https://host?", "http://host#foo", "http://host:0",
		"http://host:65536", "https://host:0080", "https://host:", "http://a,b", "http://a_b",
		"http://-a", "http://a-.b", "http://a..b", "http://a.", "http://.test", "http://a%2eb",
		"http://127.1", "http://1.2.3.256", "http://0177.0.0.1", "http://0x7f000001", "http://2130706433",
		"http://::1", "http://[dead]", "http://[:::]", "http://[::1%zone]", "http://[127.0.0.1]",
		"http://a b", " https://host", "http://host\n", "http://host\x00", "http://a;echo", "http://$(id)",
		"http://" + strings.Repeat("a", 64) + ".test", "http://" + strings.Repeat(strings.Repeat("b", 62)+".", 4) + "ab",
	} {
		if _, ok := installOrigin(raw); ok {
			t.Errorf("accepted origin %q", raw)
		}
	}
}

func TestInstallInputShellBoundary(t *testing.T) {
	const inherited = "https://inherited.example"
	t.Setenv("LINKSENSE_PUBLIC_BASE_URL", inherited)
	t.Setenv("LINKSENSE_HTTP_PORT", "9999")
	check := func(r request, origin, port string) {
		t.Helper()
		cmd := shellCommand("/private", "en-US", r)
		if cmd == nil {
			t.Fatalf("rejected %s", r.Action)
		}
		for key, want := range map[string]string{"LINKSENSE_PUBLIC_BASE_URL": origin, "LINKSENSE_HTTP_PORT": port} {
			var count int
			for _, entry := range cmd.Environ() {
				if value, ok := strings.CutPrefix(entry, key+"="); ok {
					count++
					if value != want {
						t.Fatalf("unexpected %s for %s", key, r.Action)
					}
				}
			}
			if count != 1 {
				t.Errorf("%s for %s has %d definitions", key, r.Action, count)
			}
		}
	}
	for _, action := range []string{"plan", "install"} {
		check(request{Action: action, Edition: "core", PublicURL: "https://host.test:443/", Port: 8081}, "https://host.test:443", "8081")
		check(request{Action: action, Edition: "full"}, "", "")
		for _, invalid := range []request{{Action: action, Port: -1}, {Action: action, Port: 65536}, {Action: action, PublicURL: "https://a\nPORT=3"}} {
			if shellCommand("/private", "en-US", invalid) != nil {
				t.Errorf("%s forwarded invalid input", action)
			}
		}
	}
	for _, action := range []string{"network", "status", "doctor", "overview", "upgrade", "convert", "repair", "resume", "start", "stop", "uninstall"} {
		check(request{Action: action, Port: 8081, PublicURL: "https://host.test"}, inherited, "")
	}
}
