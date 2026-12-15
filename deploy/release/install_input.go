package main

import (
	"net/netip"
	"net/url"
	"regexp"
	"strings"
)

func installPort(raw string) (int, bool) {
	if raw == "" {
		return 0, true
	}
	port := number(raw)
	if port < 1 || port > 65535 {
		return 0, false
	}
	return int(port), true
}

// Browsers can reinterpret numeric final labels as noncanonical IPv4.
var numericHostSuffix = regexp.MustCompile(`(?i)(^|\.)([0-9]+|0x[0-9a-f]*)$`)

func installOrigin(raw string) (string, bool) {
	if raw == "" {
		return "", true
	}
	origin := strings.TrimSuffix(raw, "/")
	if len(origin) > 280 || !addressPattern.MatchString(origin) {
		return "", false
	}
	u, err := url.Parse(origin)
	if err != nil {
		return "", false
	}
	if _, ok := installPort(u.Port()); !ok {
		return "", false
	}
	host := u.Hostname()
	if _, err := netip.ParseAddr(host); err == nil {
		return origin, true
	}
	if strings.HasPrefix(u.Host, "[") || len(host) > 253 || numericHostSuffix.MatchString(host) {
		return "", false
	}
	for label := range strings.SplitSeq(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return "", false
		}
	}
	return origin, true
}
