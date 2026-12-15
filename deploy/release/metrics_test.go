package main

import (
	"context"
	"math"
	"testing"
)

func TestHostMetricsLinux(t *testing.T) {
	const info = "MemTotal:  16384 kB\nMemFree:  160 kB\nMemAvailable:   4096 kB\n"
	var m hostMetrics
	m.linuxMetrics("1.23 4.56 7.89 1/443 500\n", info)
	if m.Load1 != 1.23 || m.MemoryAvailable != 4<<20 || m.MemoryTotal != 16<<20 {
		t.Fatalf("expected MemAvailable and one-minute load, got %+v", m)
	}
	for _, invalid := range []string{
		"MemTotal: 16384 kB\n", info + "MemAvailable: 1 kB\n",
		"MemTotal: 400 kB\nMemAvailable: 401 kB",
		"MemTotal: 400 kB\nMemAvailable: 20 MB",
		"MemTotal: 9223372036854775807 kB\nMemAvailable: 1 kB",
	} {
		m = hostMetrics{}
		m.linuxMetrics("NaN 2 3", invalid)
		if m.MemoryTotal != 0 || m.Load1 != -1 {
			t.Fatalf("invalid host data reported for %q: %+v", invalid, m)
		}
	}
}

func TestHostMetricsDarwin(t *testing.T) {
	const vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n" +
		"Pages free:        24.\nPages inactive:  1000.\nPages speculative: 9.\nPages purgeable: 5.\n"
	var m hostMetrics
	m.darwinMetrics("17179869184\n{ 0.00 1.11 7.89 }\n", vm)
	if m.Load1 != 0 || m.MemoryAvailable != 16<<20 || m.MemoryTotal != 16<<30 {
		t.Fatalf("expected only free and inactive pages, got %+v", m)
	}
	for _, bad := range []string{"", "Pages free: 200.", vm + "Pages inactive: -1.\n", "4096\nPages free: 1.\nPages inactive: 10."} {
		m = hostMetrics{}
		m.darwinMetrics("17179869184\n{ 1.12 2 3 }\n", bad)
		if m.MemoryTotal != 0 || m.Load1 != 1.12 {
			t.Fatalf("bad page statistics should leave load intact: %+v", m)
		}
	}
}

func TestHostMetricsCapacityAndCancellation(t *testing.T) {
	for _, raw := range []string{"", "0", "-1 1 2", "NaN 2 3", "Inf 1 2"} {
		if loadAverage(raw) != -1 {
			t.Errorf("bad load accepted: %q", raw)
		}
	}
	if free, total := capacityBytes(0, 1000, 4096); free != 0 || total != 4096000 {
		t.Fatal("full disk was treated as unknown")
	}
	for _, pair := range [][2]uint64{{1, 0}, {100, 99}, {0, math.MaxUint64}} {
		if _, total := capacityBytes(pair[0], pair[1], 4096); total != 0 {
			t.Fatal("invalid capacity accepted")
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got := readHostMetrics(ctx); got.Load1 != -1 || got.MemoryTotal != 0 || got.DiskTotal != 0 {
		t.Fatalf("cancelled read returned a measurement: %+v", got)
	}
}
