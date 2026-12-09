package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	serverProfileVersion       = 1
	serverProfileFile          = "server-profile.json"
	desktopInstancePath        = "/api/v1/system/desktop-instance"
	defaultDesktopLoginPath    = "/desktop/authorize"
	minimumDesktopVersion      = "0.1.0"
	maxInstanceDescriptorBytes = 64 << 10
	instanceDescriptorTimeout  = 10 * time.Second
)

var (
	instanceIDPattern            = regexp.MustCompile(`^[a-f0-9]{64}$`)
	versionPattern               = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)
	errProfileMissing            = errors.New("DESKTOP_SERVER_PROFILE_MISSING")
	errServerProfileInvalid      = errors.New("DESKTOP_SERVER_PROFILE_INVALID")
	errInstanceDescriptorOffline = errors.New("DESKTOP_SERVER_VERIFICATION_FAILED")
)

// ServerProfile contains public instance metadata only. Authentication and
// provider credentials remain in their existing protected stores.
type ServerProfile struct {
	Version               int    `json:"version"`
	InstanceID            string `json:"instance_id"`
	Origin                string `json:"origin"`
	DisplayName           string `json:"display_name"`
	DesktopLoginPath      string `json:"desktop_login_path"`
	MinimumDesktopVersion string `json:"minimum_desktop_version"`
}

type desktopInstanceDescriptor struct {
	InstanceID            string `json:"instance_id"`
	DisplayName           string `json:"display_name"`
	DesktopLoginPath      string `json:"desktop_login_path"`
	MinimumDesktopVersion string `json:"minimum_desktop_version"`
}

type serverProfileStore struct {
	path string
}

func newServerProfileStore(dataRoot string) serverProfileStore {
	return serverProfileStore{path: filepath.Join(dataRoot, serverProfileFile)}
}

func (s serverProfileStore) Load() (*ServerProfile, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errProfileMissing
	}
	if err != nil {
		return nil, errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	decoder.DisallowUnknownFields()
	var profile ServerProfile
	if decoder.Decode(&profile) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return nil, errors.New("DESKTOP_SERVER_PROFILE_INVALID")
	}
	return validateServerProfile(profile)
}

func (s serverProfileStore) Save(profile ServerProfile) error {
	return s.saveBeforePublishing(profile, nil)
}

func (s serverProfileStore) saveBeforePublishing(profile ServerProfile, beforePublish func() error) error {
	validated, err := validateServerProfile(profile)
	if err != nil {
		return err
	}
	data, err := json.Marshal(validated)
	if err != nil {
		return errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	temporary := s.path + ".tmp"
	if err := os.WriteFile(temporary, data, 0o600); err != nil {
		return errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	defer os.Remove(temporary)
	if beforePublish != nil {
		if err := beforePublish(); err != nil {
			return err
		}
	}
	if err := os.Rename(temporary, s.path); err != nil {
		return errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	return nil
}

func (s serverProfileStore) Delete() error {
	if err := os.Remove(s.path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return errors.New("DESKTOP_SERVER_PROFILE_UNAVAILABLE")
	}
	return nil
}

// managedServerProfileSource is the future plist, Registry or managed-file
// boundary. The first release has no enterprise source, so it returns none.
type managedServerProfileSource interface {
	Load() (*ServerProfile, error)
}

type emptyManagedServerProfileSource struct{}

func (emptyManagedServerProfileSource) Load() (*ServerProfile, error) {
	return nil, nil
}

type startupServerSelection struct {
	Profile *ServerProfile
	Fixed   bool
}

func resolveStartupServer(
	ctx context.Context,
	dataRoot string,
	development bool,
	managed managedServerProfileSource,
	client *http.Client,
	currentVersion string,
) (startupServerSelection, error) {
	server, fixed, err := configuredServerURL(development)
	if fixed {
		if err != nil {
			return startupServerSelection{Fixed: true}, err
		}
		store := newServerProfileStore(dataRoot)
		cached, cachedErr := store.Load()
		if cachedErr == nil && cached.Origin == server.String() {
			validated, err := validateServerProfileForVersion(*cached, currentVersion)
			return startupServerSelection{Profile: validated, Fixed: true}, err
		}
		if cachedErr != nil && !errors.Is(cachedErr, errProfileMissing) &&
			cachedErr.Error() == "DESKTOP_SERVER_PROFILE_UNAVAILABLE" {
			return startupServerSelection{Fixed: true}, cachedErr
		}
		profile, err := discoverServerProfile(ctx, server, client, currentVersion)
		if err == nil {
			err = store.Save(*profile)
		}
		return startupServerSelection{Profile: profile, Fixed: true}, err
	}
	if managed == nil {
		managed = emptyManagedServerProfileSource{}
	}
	profile, err := managed.Load()
	if err != nil {
		return startupServerSelection{}, err
	}
	if profile != nil {
		validated, err := validateServerProfileForVersion(*profile, currentVersion)
		return startupServerSelection{Profile: validated}, err
	}
	profile, err = newServerProfileStore(dataRoot).Load()
	if errors.Is(err, errProfileMissing) {
		return startupServerSelection{}, nil
	}
	if err != nil {
		return startupServerSelection{}, err
	}
	validated, err := validateServerProfileForVersion(*profile, currentVersion)
	return startupServerSelection{Profile: validated}, err
}

func validateServerProfile(profile ServerProfile) (*ServerProfile, error) {
	origin, err := parseServerURL(profile.Origin)
	if err != nil || profile.Version != serverProfileVersion ||
		!instanceIDPattern.MatchString(profile.InstanceID) ||
		!validServerDisplayName(profile.DisplayName) ||
		!versionPattern.MatchString(profile.MinimumDesktopVersion) {
		return nil, errors.New("DESKTOP_SERVER_PROFILE_INVALID")
	}
	loginPath, err := url.Parse(profile.DesktopLoginPath)
	if err != nil || loginPath.IsAbs() || loginPath.Host != "" || loginPath.User != nil ||
		loginPath.RawQuery != "" || loginPath.Fragment != "" || loginPath.Opaque != "" ||
		!strings.HasPrefix(loginPath.Path, "/") || strings.HasPrefix(loginPath.Path, "//") ||
		path.Clean(loginPath.Path) != loginPath.Path {
		return nil, errors.New("DESKTOP_SERVER_PROFILE_INVALID")
	}
	profile.Origin = origin.String()
	profile.DisplayName = strings.TrimSpace(profile.DisplayName)
	profile.DesktopLoginPath = loginPath.Path
	return &profile, nil
}

func validateServerProfileForVersion(profile ServerProfile, currentVersion string) (*ServerProfile, error) {
	validated, err := validateServerProfile(profile)
	if err != nil {
		return nil, err
	}
	if currentVersion == "" {
		return validated, nil
	}
	comparison, err := compareSemanticVersions(currentVersion, validated.MinimumDesktopVersion)
	if err != nil {
		return nil, errors.New("DESKTOP_SERVER_PROFILE_INVALID")
	}
	if comparison < 0 {
		return nil, desktopVersionRequiredError{Minimum: validated.MinimumDesktopVersion}
	}
	return validated, nil
}

func validServerDisplayName(value string) bool {
	value = strings.TrimSpace(value)
	return value != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= 120 &&
		!strings.ContainsFunc(value, unicode.IsControl)
}

func (p ServerProfile) ServerURL() (*url.URL, error) {
	return parseServerURL(p.Origin)
}

func discoverServerProfile(
	ctx context.Context,
	origin *url.URL,
	client *http.Client,
	currentVersion string,
) (*ServerProfile, error) {
	if origin == nil {
		return nil, errors.New("DESKTOP_SERVER_URL_INVALID")
	}
	endpoint := *origin
	endpoint.Path = desktopInstancePath
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, errors.New("DESKTOP_SERVER_VERIFICATION_FAILED")
	}
	request.Header.Set("Accept", "application/json")
	if client == nil {
		client = &http.Client{}
	}
	verificationClient := *client
	verificationClient.Timeout = instanceDescriptorTimeout
	verificationClient.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	response, err := verificationClient.Do(request)
	if err != nil {
		var certificateError *tls.CertificateVerificationError
		if !errors.As(err, &certificateError) {
			return nil, errInstanceDescriptorOffline
		}
		return nil, errors.New("DESKTOP_SERVER_VERIFICATION_FAILED")
	}
	defer response.Body.Close()
	if isDesktopAPIOutage(response) {
		return nil, errInstanceDescriptorOffline
	}
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("DESKTOP_SERVER_VERIFICATION_FAILED")
	}
	mediaType, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return nil, errors.New("DESKTOP_SERVER_DESCRIPTOR_INVALID")
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxInstanceDescriptorBytes+1))
	if err != nil || len(body) > maxInstanceDescriptorBytes {
		return nil, errors.New("DESKTOP_SERVER_DESCRIPTOR_INVALID")
	}
	decoder := json.NewDecoder(strings.NewReader(string(body)))
	decoder.DisallowUnknownFields()
	var descriptor desktopInstanceDescriptor
	if decoder.Decode(&descriptor) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return nil, errors.New("DESKTOP_SERVER_DESCRIPTOR_INVALID")
	}
	profile := ServerProfile{
		Version:               serverProfileVersion,
		InstanceID:            descriptor.InstanceID,
		Origin:                origin.String(),
		DisplayName:           descriptor.DisplayName,
		DesktopLoginPath:      descriptor.DesktopLoginPath,
		MinimumDesktopVersion: descriptor.MinimumDesktopVersion,
	}
	validated, err := validateServerProfile(profile)
	if err != nil {
		return nil, errors.New("DESKTOP_SERVER_DESCRIPTOR_INVALID")
	}
	if currentVersion != "" {
		comparison, err := compareSemanticVersions(currentVersion, validated.MinimumDesktopVersion)
		if err != nil {
			return nil, errors.New("DESKTOP_SERVER_DESCRIPTOR_INVALID")
		}
		if comparison < 0 {
			return nil, desktopVersionRequiredError{Minimum: validated.MinimumDesktopVersion}
		}
	}
	return validated, nil
}

type desktopVersionRequiredError struct {
	Minimum string
}

func (e desktopVersionRequiredError) Error() string {
	return "DESKTOP_UPDATE_REQUIRED"
}

type semanticVersion struct {
	core       [3]string
	prerelease []string
}

func parseSemanticVersion(raw string) (semanticVersion, error) {
	match := versionPattern.FindStringSubmatch(raw)
	if match == nil {
		return semanticVersion{}, errors.New("invalid semantic version")
	}
	version := semanticVersion{}
	for index := range version.core {
		version.core[index] = match[index+1]
	}
	if match[4] == "" {
		return version, nil
	}
	version.prerelease = strings.Split(match[4], ".")
	for _, identifier := range version.prerelease {
		if identifier == "" {
			return semanticVersion{}, errors.New("invalid semantic version")
		}
		if numericIdentifier(identifier) && len(identifier) > 1 && identifier[0] == '0' {
			return semanticVersion{}, errors.New("invalid semantic version")
		}
	}
	return version, nil
}

func compareSemanticVersions(left, right string) (int, error) {
	leftVersion, err := parseSemanticVersion(left)
	if err != nil {
		return 0, err
	}
	rightVersion, err := parseSemanticVersion(right)
	if err != nil {
		return 0, err
	}
	for index := range leftVersion.core {
		comparison := compareNumericIdentifiers(leftVersion.core[index], rightVersion.core[index])
		if comparison < 0 {
			return -1, nil
		}
		if comparison > 0 {
			return 1, nil
		}
	}
	if len(leftVersion.prerelease) == 0 {
		if len(rightVersion.prerelease) == 0 {
			return 0, nil
		}
		return 1, nil
	}
	if len(rightVersion.prerelease) == 0 {
		return -1, nil
	}
	for index := 0; index < len(leftVersion.prerelease) && index < len(rightVersion.prerelease); index++ {
		leftIdentifier, rightIdentifier := leftVersion.prerelease[index], rightVersion.prerelease[index]
		if leftIdentifier == rightIdentifier {
			continue
		}
		leftNumeric, rightNumeric := numericIdentifier(leftIdentifier), numericIdentifier(rightIdentifier)
		switch {
		case leftNumeric && rightNumeric:
			if compareNumericIdentifiers(leftIdentifier, rightIdentifier) < 0 {
				return -1, nil
			}
			return 1, nil
		case leftNumeric:
			return -1, nil
		case rightNumeric:
			return 1, nil
		case leftIdentifier < rightIdentifier:
			return -1, nil
		default:
			return 1, nil
		}
	}
	if len(leftVersion.prerelease) < len(rightVersion.prerelease) {
		return -1, nil
	}
	if len(leftVersion.prerelease) > len(rightVersion.prerelease) {
		return 1, nil
	}
	return 0, nil
}

func compareNumericIdentifiers(left, right string) int {
	if len(left) < len(right) {
		return -1
	}
	if len(left) > len(right) {
		return 1
	}
	if left < right {
		return -1
	}
	if left > right {
		return 1
	}
	return 0
}

func numericIdentifier(value string) bool {
	for _, character := range value {
		if character < '0' || character > '9' {
			return false
		}
	}
	return value != ""
}
