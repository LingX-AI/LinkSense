package main

import (
	"strings"
	"testing"
)

func TestArgumentsRequireDeliberateActionAndConfirmation(t *testing.T) {
	t.Setenv("LINKSENSE_VERSION", "")
	t.Setenv("LINKSENSE_HTTP_PORT", "")
	for _, line := range []string{"install core", "uninstall", "start", "repair", "upgrade", "resume", "--yes uninstall --purge", "--yes install", "--yes convert", "--yes upgrade full", "--yes", "--json", "--json --plain status", "--yes install ../anything", "--port 0 --yes install core", "--port 65536 plan full", "--version latest plan full", "--manifest bad --yes install core", "--yes --port 1000 uninstall", "--yes plan full extra", "doctor --network", "--yes unknown"} {
		if _, ok := arguments(strings.Fields(line)); ok {
			t.Errorf("accepted %q", line)
		}
	}
	for _, line := range []string{"", "--lang en-US", "--json status", "--json doctor", "--plain --yes resume", "--json --yes install core", "--yes upgrade", "--yes uninstall", "--yes convert full", "check-convert core", "plan full", "--port 1234 --version v0.3.16 plan core", "--yes diagnose", "--yes network"} {
		if _, ok := arguments(strings.Fields(line)); !ok {
			t.Errorf("rejected %q", line)
		}
	}
}

func TestActionEnvironment(t *testing.T) {
	for _, line := range []string{"stop", "--json stop", "--yes stop full", "--yes overview", "--yes check-update", "credential", "--json credential", "--plain credential", "address", "--plain address", "--json address"} {
		if _, ok := arguments(strings.Fields(line)); ok {
			t.Errorf("accepted %q", line)
		}
	}
	if _, ok := arguments([]string{"--yes", "stop"}); !ok {
		t.Fatal("confirmed stop rejected")
	}
	t.Setenv("LINKSENSE_VERSION", "v0.3.16")
	t.Setenv("LINKSENSE_HTTP_PORT", "8111")
	o, ok := arguments([]string{"--json", "--yes", "install", "full"})
	if !ok || o.request != (request{Action: "install", Edition: "full", Version: "v0.3.16", Port: 8111}) || !o.json {
		t.Fatal(o)
	}
	t.Setenv("LINKSENSE_HTTP_PORT", "bad")
	if _, ok := arguments([]string{"--yes", "install", "core"}); ok {
		t.Fatal("unsafe fallback to default port")
	}
}

func TestInstallDefaultsFollowEnvironmentOnlyForNewInstalls(t *testing.T) {
	t.Setenv("LINKSENSE_PUBLIC_BASE_URL", "https://example.org/")
	t.Setenv("LINKSENSE_HTTP_PORT", "19001")
	for _, args := range []string{"", "plan core", "--yes install full"} {
		o, ok := arguments(strings.Fields(args))
		if !ok || o.PublicURL != "https://example.org" || o.Port != 19001 {
			t.Fatalf("unexpected defaults for %s", args)
		}
	}
	t.Setenv("LINKSENSE_PUBLIC_BASE_URL", "https://user:secret@host")
	if _, ok := arguments([]string{"plan", "full"}); ok {
		t.Fatal("accepted userinfo")
	}
	if o, ok := arguments([]string{"--yes", "upgrade"}); !ok || o.PublicURL != "" || o.Port != 0 {
		t.Fatal("custom settings affected maintenance")
	}
}

func TestLocaleAndOutput(t *testing.T) {
	if locale("pt_BR.UTF-8") != "pt-BR" || locale("zz") != "zh-CN" || locale("C") != "zh-CN" {
		t.Fatal("locale selection")
	}
	for _, lang := range languages {
		for _, e := range []event{
			{Type: "doctor", Code: "host"}, {Type: "doctor", Code: "installed"},
			{Type: "startup", Available: 6120, Required: 6144}, {Type: "startup", Available: 7000, Required: 3392},
			{Type: "layer", Image: "DOCLING", Layer: "aaaa", Rate: 14332, Bytes: 338800, Size: 1000000},
			{Type: "stage", Step: 4, Total: 7}, {Type: "stage", Step: 8, Total: 9},
			{Type: "network", Code: "credentials", Source: "fail"}, {Type: "image", Image: "GATEWAY", Source: "cache"},
			{Type: "failure", Code: "migration_pending"}, {Type: "status", Code: "pending", Version: "v0.3.16", Edition: "core", Port: 8081},
			{Type: "finish", Exit: 130}, {Type: "finish", Exit: 0, Action: "install"}, {Type: "memory", Available: 8192, Required: 10240},
			{Type: "installed"}, {Type: "credential", Code: "pending", Credential: strings.Repeat("a", 64)},
			{Type: "credential", Code: "expired"}, {Type: "credential", Code: "not_required"},
		} {
			text := formatEvent(lang, e)
			if (e.Credential != "" && strings.Contains(text, e.Credential)) ||
				(e.Type == "installed" || e.Code == "pending" && e.Type == "credential") && !strings.Contains(text, "linksense credential") {
				t.Errorf("%s: text logs must contain only the private retrieval hint", lang)
			}
			if text == "" || strings.Contains(text, "%!") || strings.ContainsAny(text, "\n\r\x1b") {
				t.Errorf("bad %s %s: %q", lang, e.Type, text)
			}
		}
	}
}
