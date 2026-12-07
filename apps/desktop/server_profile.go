package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	serverProfileVersion       = 1
	serverProfileFile          = "server-profile.json"
	desktopInstancePath        = "/.well-known/linksense-desktop"
	defaultDesktopLoginPath    = "/desktop/authorize"
	minimumDesktopVersion      = "0.1.0"
	maxInstanceDescriptorBytes = 64 << 10
	instanceDescriptorTimeout  = 10 * time.Second
)

var (
	instanceIDPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
	versionPattern    = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
	errProfileMissing = errors.New("DESKTOP_SERVER_PROFILE_MISSING")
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
	if err := os.Rename(temporary, s.path); err != nil {
		_ = os.Remove(temporary)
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
	dataRoot string,
	development bool,
	managed managedServerProfileSource,
) (startupServerSelection, error) {
	server, fixed, err := configuredServerURL(development)
	if fixed {
		if err != nil {
			return startupServerSelection{Fixed: true}, err
		}
		profile := fixedServerProfile(server)
		return startupServerSelection{Profile: &profile, Fixed: true}, nil
	}
	if managed == nil {
		managed = emptyManagedServerProfileSource{}
	}
	profile, err := managed.Load()
	if err != nil {
		return startupServerSelection{}, err
	}
	if profile != nil {
		validated, err := validateServerProfile(*profile)
		return startupServerSelection{Profile: validated}, err
	}
	profile, err = newServerProfileStore(dataRoot).Load()
	if errors.Is(err, errProfileMissing) {
		return startupServerSelection{}, nil
	}
	return startupServerSelection{Profile: profile}, err
}

func fixedServerProfile(server *url.URL) ServerProfile {
	origin := server.String()
	instanceHash := sha256.Sum256([]byte(origin))
	return ServerProfile{
		Version:               serverProfileVersion,
		InstanceID:            hex.EncodeToString(instanceHash[:]),
		Origin:                origin,
		DisplayName:           "LinkSense",
		DesktopLoginPath:      defaultDesktopLoginPath,
		MinimumDesktopVersion: minimumDesktopVersion,
	}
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
		return nil, errors.New("DESKTOP_SERVER_VERIFICATION_FAILED")
	}
	defer response.Body.Close()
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
	if currentVersion != "" && compareReleaseVersions(currentVersion, validated.MinimumDesktopVersion) < 0 {
		return nil, desktopVersionRequiredError{Minimum: validated.MinimumDesktopVersion}
	}
	return validated, nil
}

type desktopVersionRequiredError struct {
	Minimum string
}

func (e desktopVersionRequiredError) Error() string {
	return "DESKTOP_UPDATE_REQUIRED"
}

func compareReleaseVersions(left, right string) int {
	leftParts := versionPattern.FindStringSubmatch(left)
	rightParts := versionPattern.FindStringSubmatch(right)
	if leftParts == nil || rightParts == nil {
		return -1
	}
	for index := 1; index <= 3; index++ {
		leftPart, leftErr := strconv.ParseUint(leftParts[index], 10, 64)
		rightPart, rightErr := strconv.ParseUint(rightParts[index], 10, 64)
		if leftErr != nil || rightErr != nil {
			return -1
		}
		if leftPart < rightPart {
			return -1
		}
		if leftPart > rightPart {
			return 1
		}
	}
	return 0
}
