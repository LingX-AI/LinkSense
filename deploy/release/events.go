package main

import (
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

var (
	versionPattern = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)
	digestPattern  = regexp.MustCompile(`^[a-f0-9]{64}$`)
	layerPattern   = regexp.MustCompile(`^[a-f0-9]{1,64}$`)
)

func oneOf(value string, options ...string) bool {
	return slices.Contains(options, value)
}

func number(s string) int64 {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 0 || strconv.FormatInt(n, 10) != s {
		return -1
	}
	return n
}

// FD 3 carries a small private protocol. Never turn engine stdout (which can
// contain the initialization credential) or arbitrary Docker text into events.
func parseEvent(line string) (event, bool) {
	f := strings.Split(line, " ")
	e := event{Type: f[0]}
	switch e.Type {
	case "installed":
		return e, len(f) == 1
	case "cleanup":
		if len(f) != 4 {
			break
		}
		a, b, c := number(f[1]), number(f[2]), number(f[3])
		if min(a, b, c) < 0 || max(a, b, c) > 13 || a+b+c > 13 {
			break
		}
		e.Removed, e.Shared, e.Unverified = int(a), int(b), int(c)
		return e, true
	case "stage", "images":
		if len(f) != 3 {
			break
		}
		n, total := number(f[1]), number(f[2])
		if n < 0 || n > total || total < 1 || total > 64 {
			break
		}
		e.Total = int(total)
		if e.Type == "images" {
			e.Missing = int(n)
			return e, true
		}
		e.Step = int(n)
		return e, n > 0 && (total == 7 || total == 9)
	case "release":
		if len(f) != 3 {
			break
		}
		e.Version, e.Manifest = f[1], f[2]
		return e, len(e.Version) <= 64 && versionPattern.MatchString(e.Version) && digestPattern.MatchString(e.Manifest)
	case "port":
		if len(f) != 2 {
			break
		}
		e.Port = int(number(f[1]))
		return e, e.Port > 0 && e.Port <= 65535
	case "memory", "startup", "storage":
		if len(f) != 3 {
			break
		}
		e.Available, e.Required = number(f[1]), number(f[2])
		return e, e.Available >= 0 && e.Required > 0
	case "image", "pull", "layer":
		if len(f) < 3 || !oneOf(f[1], "BUSYBOX", "POSTGRES", "DOCLING", "LINKSENSE_WORKER", "ELASTICSEARCH", "LINKSENSE_API", "LINKSENSE_MIGRATE", "LINKSENSE_WEB", "LINKSENSE_RUNNER", "GATEWAY", "REDIS", "MINIO", "MINIO_CLIENT") {
			break
		}
		e.Image = f[1]
		if e.Type == "layer" {
			if len(f) != 5 {
				break
			}
			e.Layer, e.Bytes, e.Size = f[2], number(f[3]), number(f[4])
			return e, layerPattern.MatchString(e.Layer) && e.Bytes > 0 && e.Bytes <= e.Size
		}
		e.Source = f[2]
		return e, len(f) == 3 && (oneOf(e.Source, "origin", "mirror") || (e.Type == "image" && e.Source == "cache"))
	case "network":
		if len(f) != 3 {
			break
		}
		e.Code, e.Source = f[1], f[2]
		return e, oneOf(e.Code, "terminal", "docker", "credentials", "pull", "tokenizer") && oneOf(e.Source, "pass", "fail")
	case "deferred", "failure", "probe", "doctor":
		if len(f) != 2 {
			break
		}
		e.Code = f[1]
		switch e.Type {
		case "deferred":
			return e, e.Code == "storage"
		case "probe":
			return e, e.Code == "full"
		case "doctor":
			return e, oneOf(e.Code, "host", "installed")
		default:
			if _, known := dockerIssues[e.Code]; known {
				return e, true
			}
			return e, oneOf(e.Code, "capability", "convert_check_image_missing", "cpu_required", "credential", "download", "engine", "invalid_config", "locked", "memory", "operation_pending", "postgres_backup", "postgres_backup_size", "postgres_runtime", "probe", "pull", "required_command", "stability", "storage", "sysctl", "tools", "permissions", "docker", "migration_pending", "no_checkpoint", "port", "missing", "network")
		}
	}
	return event{}, false
}

// Docker reports individual layer samples, not an aggregate byte total.
// Drop the old attempt when a registry changes or a transfer restarts.
type layerSample struct {
	at    time.Time
	bytes int64
}

type progress map[string]map[string]layerSample

func (p progress) measure(e *event, now time.Time) {
	switch e.Type {
	case "image", "pull":
		delete(p, e.Image)
	case "layer":
		layers := p[e.Image]
		if layers == nil || len(layers) > 512 {
			layers = make(map[string]layerSample)
			p[e.Image] = layers
		}
		if prev, ok := layers[e.Layer]; ok && e.Bytes > prev.bytes && now.Sub(prev.at) >= time.Second {
			e.Rate = int64(float64(e.Bytes-prev.bytes) / now.Sub(prev.at).Seconds())
		}
		layers[e.Layer] = layerSample{now, e.Bytes}
	}
}

func writeEvent(w *json.Encoder, e event) error {
	// A zero value is meaningful for these types, even on a fully cached install.
	switch e.Type {
	case "finish":
		return w.Encode(struct {
			event
			ExitCode int `json:"exit_code"`
		}{e, e.Exit})
	case "images":
		return w.Encode(struct {
			event
			Missing int `json:"missing"`
		}{e, e.Missing})
	case "memory", "startup", "storage":
		return w.Encode(struct {
			event
			Available int64 `json:"available_mib"`
		}{e, e.Available})
	default:
		return w.Encode(e)
	}
}
