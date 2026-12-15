package main

import (
	"context"
	"math"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Host telemetry is advisory. Installation checks the Docker engine's
// separate resource budgets. A zero total or negative load means unknown.
type hostMetrics struct {
	CPUs                         int
	Load1                        float64
	MemoryAvailable, MemoryTotal uint64
	DiskAvailable, DiskTotal     uint64
}

func readHostMetrics(ctx context.Context) hostMetrics {
	m := hostMetrics{CPUs: runtime.NumCPU(), Load1: -1}
	if ctx.Err() != nil {
		return m
	}
	// Use the system volume. Following an arbitrary install path as root
	// could activate a network mount or stall even before Doctor runs.
	var fs syscall.Statfs_t
	if syscall.Statfs("/", &fs) == nil && fs.Bsize > 0 {
		m.DiskAvailable, m.DiskTotal = capacityBytes(fs.Bavail, fs.Blocks, uint64(fs.Bsize))
	}
	output := func(data []byte, err error) string {
		if err != nil {
			return ""
		}
		return string(data)
	}
	switch runtime.GOOS {
	case "linux":
		m.linuxMetrics(output(os.ReadFile("/proc/loadavg")), output(os.ReadFile("/proc/meminfo")))
	case "darwin":
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		read := func(path string, args ...string) string {
			cmd := exec.CommandContext(ctx, path, args...)
			cmd.Env = []string{"LC_ALL=C"}
			return output(cmd.Output())
		}
		m.darwinMetrics(read("/usr/sbin/sysctl", "-n", "hw.memsize", "vm.loadavg"), read("/usr/bin/vm_stat"))
	}
	return m
}

func capacityBytes(available, total, unit uint64) (uint64, uint64) {
	if unit == 0 || available > total || total > math.MaxUint64/unit {
		return 0, 0
	}
	return available * unit, total * unit
}

func loadAverage(raw string) float64 {
	fields := strings.Fields(raw)
	if len(fields) < 3 {
		return -1
	}
	n, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || n < 0 || math.IsNaN(n) || math.IsInf(n, 0) {
		return -1
	}
	return n
}

func memoryCounter(raw, name, suffix string) int64 {
	var value int64 = -1
	for line := range strings.SplitSeq(raw, "\n") {
		if field, found := strings.CutPrefix(line, name+":"); found {
			digits, ok := strings.CutSuffix(strings.TrimSpace(field), suffix)
			if !ok || value >= 0 {
				return -1
			}
			value = number(digits)
			if value < 0 {
				return -1
			}
		}
	}
	return value
}

func (m *hostMetrics) linuxMetrics(load, info string) {
	m.Load1 = loadAverage(load)
	available := memoryCounter(info, "MemAvailable", " kB")
	total := memoryCounter(info, "MemTotal", " kB")
	if available >= 0 && total > 0 {
		m.MemoryAvailable, m.MemoryTotal = capacityBytes(uint64(available), uint64(total), 1024)
	}
}

func (m *hostMetrics) darwinMetrics(sysctl, vm string) {
	size, load, _ := strings.Cut(sysctl, "\n")
	m.Load1 = loadAverage(strings.Trim(load, "{} \n"))
	total := number(size)
	header, _, _ := strings.Cut(vm, "\n")
	bytes, found := strings.CutPrefix(header, "Mach Virtual Memory Statistics: (page size of ")
	digits, valid := strings.CutSuffix(bytes, " bytes)")
	if !found || !valid {
		return
	}
	page := number(digits)
	// Approximate reclaimable RAM without adding overlapping page classes.
	free := memoryCounter(vm, "Pages free", ".")
	inactive := memoryCounter(vm, "Pages inactive", ".")
	if free >= 0 && inactive >= 0 && total > 0 && page > 0 && total%page == 0 {
		m.MemoryAvailable, m.MemoryTotal = capacityBytes(uint64(free)+uint64(inactive), uint64(total/page), uint64(page))
	}
}
