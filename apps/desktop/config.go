package main

import (
	"errors"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// Set only for fixed-instance builds. Universal packages resolve the server at runtime.
var desktopServerURL string

func configuredServerURL(development bool) (*url.URL, bool, error) {
	raw := desktopServerURL
	if raw == "" && development {
		raw = os.Getenv("LINKSENSE_DESKTOP_DEV_SERVER_URL")
	}
	if raw == "" {
		return nil, false, nil
	}
	server, err := parseServerURL(raw)
	return server, true, err
}

func parseServerURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Path != "" && u.Path != "/") || u.Opaque != "" || strings.ContainsAny(raw, "?#\r\n\x00") {
		return nil, errors.New("DESKTOP_SERVER_URL_INVALID")
	}
	// Self-hosted deployments commonly run on an intranet without TLS; the
	// signed desktop build trusts the origin it was packaged with, not the
	// transport. HTTPS is still recommended where it is available.
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, errors.New("DESKTOP_SERVER_URL_INVALID")
	}
	if port := u.Port(); port != "" {
		value, err := strconv.ParseUint(port, 10, 16)
		if err != nil || value == 0 {
			return nil, errors.New("DESKTOP_SERVER_URL_INVALID")
		}
	}
	u.Host = strings.ToLower(u.Host)
	u.Path, u.RawPath = "", ""
	return u, nil
}
