package main

import (
	"context"
	"encoding/base64"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// SaveCloudWorkbenchArtifact saves an authorized cloud file using the system
// Save dialog. Cancellation returns nil. A receipt exposes the chosen basename
// and, when available, a single-use Finder handle.
func (d *Desktop) SaveCloudWorkbenchArtifact(ctx context.Context, conversationID, fileID, suggestedName string) (*ArtifactDownloadSaved, error) {
	if runtime.GOOS != "darwin" || !d.desktopWorkbench || d.session == nil {
		return nil, errArtifactDownloadUnavailable
	}
	if err := d.checkCaller(ctx); err != nil {
		return nil, err
	}
	if !validUUID(conversationID) || !validUUID(fileID) {
		return nil, errArtifactDownloadInvalid
	}
	lease, err := requireAccount(&d.account)
	if err != nil || !d.localCodexAuthorized(lease) {
		return nil, errAccountRequired
	}
	if !d.cloudArtifactSaveBusy.CompareAndSwap(false, true) {
		return nil, errArtifactDownloadUnavailable
	}
	defer d.cloudArtifactSaveBusy.Store(false)

	page := mygo.CallerPage(ctx)
	// Bind the offer to the document that opened the dialog. A full tracker
	// still permits the user to save and receive a receipt without a handle.
	handle, _ := d.downloads.begin(lease, page)
	var saved *ArtifactDownloadSaved
	defer func() {
		if handle != "" && (saved == nil || saved.Handle == "") {
			d.downloads.cancel(page, handle)
		}
	}()
	name := safeCloudArtifactName(suggestedName)
	if downloads, err := mygo.App.Path(mygo.PathDownloads); err == nil {
		name = filepath.Join(downloads, name)
	}
	save := d.cloudArtifactSaveDialog
	if save == nil {
		save = mygo.Dialog.Save
	}
	target, err := save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), DefaultPath: name, CreateDirectories: true,
	})
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	if target == "" {
		return nil, nil
	}
	if !d.localCodexAuthorized(lease) || d.checkCaller(ctx) != nil {
		return nil, errArtifactDownloadStale
	}
	ctx, cancel := context.WithTimeout(ctx, artifactDownloadLifetime)
	defer cancel()
	defer context.AfterFunc(lease.sessionCtx, cancel)()
	saved, err = d.saveCloudArtifact(ctx, lease, conversationID, fileID, target, handle)
	if saved != nil && saved.Handle != "" &&
		(d.checkCaller(ctx) != nil || !d.localCodexAuthorized(lease)) {
		saved.Handle = ""
	}
	return saved, err
}

func safeCloudArtifactName(name string) string {
	if !utf8.ValidString(name) || len(name) > 255 || name == "" || name == "." || name == ".." ||
		strings.ContainsAny(name, "/\\:") || strings.ContainsFunc(name, unicode.IsControl) {
		return "download"
	}
	return name
}

func (d *Desktop) saveCloudArtifact(
	ctx context.Context, lease accountLease, conversationID, fileID, target, handle string,
) (*ArtifactDownloadSaved, error) {
	if !validArtifactDownloadPath(target) {
		return nil, errArtifactDownloadInvalid
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(target))
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	name := filepath.Base(target)
	path := filepath.Join(parent, name)
	dataRoot, err := filepath.EvalSymlinks(d.dataRoot)
	if err != nil || localPathWithin(dataRoot, path) {
		return nil, errArtifactDownloadInvalid
	}
	dir, err := os.OpenRoot(parent)
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	defer dir.Close()

	token, err := d.ensureAccessToken(ctx, lease)
	if err != nil || !d.localCodexAuthorized(lease) || ctx.Err() != nil {
		return nil, errArtifactDownloadStale
	}
	endpoint := *d.server
	endpoint.Path = "/api/v1/conversations/" + conversationID + "/files/" + fileID + "/download"
	endpoint.RawQuery = "execution_target=cloud"
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, errArtifactDownloadInvalid
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Accept-Encoding", "identity")
	response, err := d.roundTrip(request)
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	defer response.Body.Close()
	disposition, _, err := mime.ParseMediaType(response.Header.Get("Content-Disposition"))
	if err != nil || response.StatusCode != http.StatusOK || disposition != "attachment" || response.ContentLength < 0 {
		return nil, errArtifactDownloadUnavailable
	}
	tempName := ".linksense-save-" + base64.RawURLEncoding.EncodeToString(randomLoginBytes())
	temp, err := dir.OpenFile(tempName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	defer dir.Remove(tempName)
	written, copyErr := io.Copy(temp, io.LimitReader(response.Body, response.ContentLength))
	info, _ := temp.Stat()
	if err := temp.Close(); copyErr != nil || err != nil || written != response.ContentLength {
		return nil, errArtifactDownloadUnavailable
	}
	saved, err := d.downloads.commitNativeSave(handle, path, info, func() error {
		return d.account.withLease(lease, func() error {
			if ctx.Err() != nil || d.session.signOutPending.Load() {
				return errArtifactDownloadStale
			}
			return dir.Rename(tempName, name)
		})
	})
	if err != nil {
		return nil, errArtifactDownloadUnavailable
	}
	return saved, nil
}
