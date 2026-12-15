package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestEventBoundary(t *testing.T) {
	if e, ok := parseEvent("cleanup 9 2 0"); !ok || e.Removed != 9 || e.Shared != 2 || e.Unverified != 0 {
		t.Fatal("lost uninstall summary")
	}
	for _, invalid := range []string{"cleanup -1 1 0", "cleanup 1 2", "cleanup 1 2 secret", "cleanup 13 1 0"} {
		if _, ok := parseEvent(invalid); ok {
			t.Fatal(invalid)
		}
	}
	if e, ok := parseEvent("startup 3391 3392"); !ok || e.Available != 3391 || e.Required != 3392 {
		t.Error("cold-start admission must be distinct from Docker allocation")
	} else if !strings.Contains(formatEvent("zh-CN", e), "还差 1 MiB") {
		t.Error("show how much memory to free before retrying")
	}
	good := []string{"stage 2 7", "stage 9 9", "memory 8100 8192", "storage 0 2048", "release v0.3.16 " + strings.Repeat("f", 64), "images 0 11", "image LINKSENSE_API cache", "pull DOCLING origin", "network credentials fail", "failure postgres_backup", "probe full", "port 18081", "deferred storage", "layer GATEWAY 0badbee1 12345 5000000"}
	for _, s := range good {
		if _, ok := parseEvent(s); !ok {
			t.Errorf("rejected %q", s)
		}
	}
	bad := []string{"", "failure secret_string", "failure docker\nTOKEN=abc", "stage 0 7", "stage 8 7", "stage 1 100", "port 65536", "port 01", "port -2", "images 5 3", "memory 1 2 3", "release v1.2.3 abc", "image SECRET cache", "pull LINKSENSE_API cache", "image DOCLING https://registry/secret", "layer DOCLING bad 5000 100", "layer DOCLING 12 0 0", "network secret pass", "probe failed", "stage\t1 7", "port 22\x1b[1m", "layer GATEWAY 00000000 11 999999999999999999999"}
	for _, s := range bad {
		if _, ok := parseEvent(s); ok {
			t.Errorf("accepted %q", s)
		}
	}
}

func TestLayerRateIsLocalToASingleAttempt(t *testing.T) {
	samples := make(progress)
	now := time.Now()
	e := event{Type: "layer", Image: "GATEWAY", Layer: "00000000", Bytes: 200, Size: 10000}
	tick := func(want int64) {
		t.Helper()
		e.Rate = 0
		samples.measure(&e, now)
		if e.Rate != want {
			t.Fatalf("got %d, want %d", e.Rate, want)
		}
		now = now.Add(2 * time.Second)
	}
	tick(0)
	e.Bytes = 700
	tick(250)
	e.Bytes = 300
	tick(0)
	samples.measure(&event{Type: "pull", Image: e.Image}, now)
	e.Bytes = 600
	tick(0)
	e.Layer = "abcdef02"
	tick(0)
}

func TestMachineEventsIncludeMeaningfulZeros(t *testing.T) {
	for _, tc := range []struct {
		e   event
		key string
	}{
		{event{Type: "finish"}, "exit_code"}, {event{Type: "images"}, "missing"}, {event{Type: "storage"}, "available_mib"},
		{event{Type: "startup"}, "available_mib"},
	} {
		var out strings.Builder
		if err := writeEvent(json.NewEncoder(&out), tc.e); err != nil || !strings.Contains(out.String(), `"`+tc.key+`":0`) {
			t.Errorf("%s: %v", out.String(), err)
		}
	}
}
