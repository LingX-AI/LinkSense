package main

import "context"

// request describes one explicitly selected operation. Only the shell
// engine validates and changes the installed instance and its checkpoints.
type request struct {
	Action    string
	Edition   string
	Version   string
	Manifest  string
	Port      int
	PublicURL string

	PurgeDigest  string `json:"-"`
	Confirmation string `json:"-"`
}

type purgeScope struct {
	Directory, Volumes, Networks, Digest string
}

type event struct {
	Removed    int `json:"removed_images,omitempty"`
	Shared     int `json:"shared_images,omitempty"`
	Unverified int `json:"unverified_images,omitempty"`

	Type       string `json:"type"`
	Action     string `json:"action"`
	Edition    string `json:"edition,omitempty"`
	Version    string `json:"version,omitempty"`
	Address    string `json:"-"`
	Credential string `json:"-"`
	Target     string `json:"-"`
	Manifest   string `json:"manifest_sha256,omitempty"`
	Port       int    `json:"port,omitempty"`
	Code       string `json:"code,omitempty"`
	Step       int    `json:"step,omitempty"`
	Total      int    `json:"total,omitempty"`
	Image      string `json:"image,omitempty"`
	Source     string `json:"source,omitempty"`
	Layer      string `json:"layer,omitempty"`
	Bytes      int64  `json:"bytes,omitempty"`
	Size       int64  `json:"size,omitempty"`
	Rate       int64  `json:"bytes_per_second,omitempty"`
	Available  int64  `json:"available_mib,omitempty"`
	Required   int64  `json:"required_mib,omitempty"`
	Missing    int    `json:"missing,omitempty"`
	Archive    string `json:"archive,omitempty"`
	Exit       int    `json:"-"`
	Elapsed    int64  `json:"elapsed_ms"`

	Scope purgeScope `json:"-"`
}

type runner func(context.Context, request, func(event)) int

// Wait for stateful work and service shutdown to complete even after Ctrl+C.
func protected(action string, stage int) bool {
	return oneOf(action, "uninstall", "purge", "start", "stop") || stage >= 5
}
