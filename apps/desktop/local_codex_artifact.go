package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const localCodexPreviewLimit = 256 << 10

var (
	errLocalCodexArtifact            = errors.New("DESKTOP_CODEX_ARTIFACT_UNAVAILABLE")
	errLocalCodexArtifactConflict    = errors.New("DESKTOP_CODEX_ARTIFACT_CONFLICT")
	errLocalCodexArtifactUnsupported = errors.New("DESKTOP_CODEX_ARTIFACT_UNSUPPORTED")
	showItemInFolder                 = func(path string) { mygo.Shell.ShowItemInFolder(path) }
)

type LocalCodexArtifact struct {
	Name         string `json:"name"`
	State        string `json:"state"`
	Text         string `json:"text,omitempty"`
	RelativePath string `json:"relativePath,omitempty"`
	Revision     string `json:"revision,omitempty"`
	Editable     bool   `json:"editable,omitzero"`
}

func (artifact LocalCodexArtifact) MarshalJSON() ([]byte, error) {
	type fields LocalCodexArtifact
	var text *string
	if artifact.State == "text" {
		text = &artifact.Text
	}
	return json.Marshal(struct {
		fields
		Text *string `json:"text,omitempty"`
	}{fields: fields(artifact), Text: text})
}

type LocalCodexArtifactSave struct {
	State    string `json:"state"`
	Revision string `json:"revision,omitempty"`
}

func (d *Desktop) localCodexArtifactRoot(ctx context.Context, run *desktopLocalCodexRun, threadID string) (string, error) {
	thread, err := run.client.Read(ctx, threadID)
	if err != nil {
		return "", err
	}
	root, err := d.localCodexWorkspacePath(thread.Cwd)
	if err != nil || root != thread.Cwd || !validLocalCodexArtifactPath(filepath.ToSlash(root[len(filepath.VolumeName(root)):])) {
		return "", errLocalCodexArtifact
	}
	d.mu.RLock()
	dataRoot := d.dataRoot
	d.mu.RUnlock()
	privateRoot, err := filepath.EvalSymlinks(dataRoot)
	if err != nil || !artifactRootsDisjoint(root, privateRoot) {
		return "", errLocalCodexArtifact
	}
	return root, nil
}

func artifactRootsDisjoint(workspace, privateRoot string) bool {
	// A lexical path comparison misses aliases on case-insensitive volumes.
	return !artifactHasAncestor(workspace, privateRoot) && !artifactHasAncestor(privateRoot, workspace)
}

func artifactHasAncestor(path, ancestor string) bool {
	expected, err := os.Stat(ancestor)
	if err != nil {
		return true
	}
	for {
		info, err := os.Stat(path)
		if err != nil || os.SameFile(info, expected) {
			return true
		}
		parent := filepath.Dir(path)
		if parent == path {
			return false
		}
		path = parent
	}
}

func (d *Desktop) localCodexArtifactPath(
	ctx context.Context, run *desktopLocalCodexRun, threadID, path string,
) (string, string, error) {
	root, err := d.localCodexArtifactRoot(ctx, run, threadID)
	if err != nil {
		return "", "", err
	}
	name, err := localCodexArtifactName(root, path)
	return root, name, err
}

func localCodexArtifactName(root, path string) (string, error) {
	name, err := localCodexArtifactRelativeName(root, path)
	if err != nil {
		return "", err
	}
	full := filepath.Join(root, filepath.FromSlash(name))
	canonical, err := filepath.EvalSymlinks(full)
	if err != nil || canonical != full {
		return "", errLocalCodexArtifact
	}
	return name, nil
}

func localCodexArtifactRelativeName(root, path string) (string, error) {
	if len(path) > 4096 || !utf8.ValidString(path) || strings.ContainsFunc(path, unicode.IsControl) {
		return "", errLocalCodexArtifact
	}
	native := filepath.FromSlash(path)
	path = filepath.ToSlash(native)
	volume := filepath.VolumeName(native)
	if strings.HasPrefix(path, "//") || !validLocalCodexArtifactPath(path[len(volume):]) {
		return "", errLocalCodexArtifact
	}
	if filepath.IsAbs(native) {
		relative, err := filepath.Rel(root, native)
		if err != nil {
			return "", errLocalCodexArtifact
		}
		path = filepath.ToSlash(relative)
	} else if volume != "" {
		return "", errLocalCodexArtifact
	}
	if !filepath.IsLocal(filepath.FromSlash(path)) || !validLocalRelativePath(path, false) {
		return "", errLocalCodexArtifact
	}
	return path, nil
}

func validLocalCodexArtifactPath(path string) bool {
	for _, segment := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		// Reject traversal and aliases for Git metadata on every platform.
		name := strings.ToLower(strings.Map(func(r rune) rune {
			if unicode.Is(unicode.Cf, r) {
				return -1
			}
			return r
		}, segment))
		if name == "" || name == "." || name == ".." || name == ".git" || strings.HasPrefix(name, "git~") || strings.ContainsRune(segment, '\\') {
			return false
		}
		if runtime.GOOS != "windows" {
			continue
		}
		if strings.TrimRight(segment, " .") != segment || strings.ContainsAny(segment, ":<>\"|?*") {
			return false
		}
		stem, _, _ := strings.Cut(name, ".")
		stem = strings.TrimRight(stem, " ")
		switch stem {
		case "con", "prn", "aux", "nul", "conin$", "conout$":
			return false
		}
		if strings.HasPrefix(stem, "com") || strings.HasPrefix(stem, "lpt") {
			if digit, bytes := utf8.DecodeRuneInString(stem[3:]); len(stem) == 3+bytes && strings.ContainsRune("123456789¹²³", digit) {
				return false
			}
		}
	}
	return true
}

func openLocalCodexArtifactParent(root, path string) (*os.Root, string, error) {
	name, err := localCodexArtifactRelativeName(root, path)
	if err != nil {
		return nil, "", err
	}
	workspace, err := os.OpenRoot(root)
	if err != nil {
		return nil, "", errLocalCodexArtifact
	}
	defer workspace.Close()
	parent, err := workspace.OpenRoot(filepath.Dir(name))
	if err != nil {
		return nil, "", errLocalCodexArtifact
	}
	if !localCodexArtifactParentCurrent(root, name, parent) {
		parent.Close()
		return nil, "", errLocalCodexArtifact
	}
	return parent, name, nil
}

func localCodexArtifactParentCurrent(root, name string, parent *os.Root) bool {
	if _, err := localCodexArtifactName(root, name); err != nil {
		return false
	}
	info, err := localCodexArtifactParentInfo(filepath.Join(root, filepath.Dir(name)))
	if err != nil || !info.IsDir() {
		return false
	}
	opened, err := parent.Stat(".")
	return err == nil && os.SameFile(info, opened)
}

func openLocalCodexArtifact(parent *os.Root, base string, writable bool) (*os.File, os.FileInfo, error) {
	info, err := parent.Lstat(base)
	if err != nil || !info.Mode().IsRegular() {
		return nil, nil, errLocalCodexArtifact
	}
	flags := os.O_RDONLY | syscall.O_NONBLOCK
	if writable {
		flags = os.O_RDWR | syscall.O_NONBLOCK
	}
	file, err := parent.OpenFile(base, flags, 0)
	if err != nil {
		return nil, nil, errLocalCodexArtifact
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		file.Close()
		return nil, nil, errLocalCodexArtifact
	}
	return file, opened, nil
}

func validLocalCodexArtifactText(text string) bool {
	if len(text) > localCodexPreviewLimit || !utf8.ValidString(text) {
		return false
	}
	for _, character := range text {
		if unicode.IsControl(character) && !strings.ContainsRune("\t\n\r\f", character) {
			return false
		}
	}
	return true
}

func localCodexArtifactRevision(fileID, text string) string {
	sum := sha256.Sum256([]byte(fileID + "\x00" + text))
	return hex.EncodeToString(sum[:])
}

func localCodexArtifactContents(file *os.File, info os.FileInfo) (string, error) {
	if info.Size() > localCodexPreviewLimit {
		return "", errLocalCodexArtifactUnsupported
	}
	data, err := io.ReadAll(io.LimitReader(file, localCodexPreviewLimit+1))
	if err != nil {
		return "", errLocalCodexArtifact
	}
	text := string(data)
	if len(text) > localCodexPreviewLimit || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", errLocalCodexArtifactUnsupported
	}
	current, err := file.Stat()
	if err != nil || !sameLocalCodexArtifact(info, current) || int64(len(data)) != current.Size() {
		return "", errLocalCodexArtifactConflict
	}
	return text, nil
}

func sameLocalCodexArtifact(before, after os.FileInfo) bool {
	return os.SameFile(before, after) && before.Mode() == after.Mode() &&
		before.Size() == after.Size() && before.ModTime().Equal(after.ModTime())
}

func readLocalCodexArtifact(root, path string) (LocalCodexArtifact, error) {
	parent, name, err := openLocalCodexArtifactParent(root, path)
	if err != nil {
		return LocalCodexArtifact{}, err
	}
	defer parent.Close()
	base := filepath.Base(name)
	file, info, err := openLocalCodexArtifact(parent, base, false)
	if err != nil {
		return LocalCodexArtifact{}, err
	}
	defer file.Close()
	id, previewable := localCodexArtifactIdentity(file, info)
	if !previewable {
		return LocalCodexArtifact{Name: base, State: "unsupported"}, nil
	}
	text, err := localCodexArtifactContents(file, info)
	if errors.Is(err, errLocalCodexArtifactUnsupported) {
		return LocalCodexArtifact{Name: base, State: "unsupported"}, nil
	}
	if err != nil {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	artifact := LocalCodexArtifact{Name: base, State: "text", Text: text, RelativePath: name}
	if id != "" {
		_, editable := localCodexArtifactPermissions(file, info)
		artifact.Revision = localCodexArtifactRevision(id, text)
		artifact.Editable = editable && validLocalCodexArtifactText(text)
	}
	onPath, err := parent.Lstat(base)
	if err != nil || !sameLocalCodexArtifact(info, onPath) || !localCodexArtifactParentCurrent(root, name, parent) {
		return LocalCodexArtifact{}, errLocalCodexArtifact
	}
	return artifact, nil
}

func saveLocalCodexArtifact(root, path, revision, text string, admit func(func() error) error) (LocalCodexArtifactSave, error) {
	result := LocalCodexArtifactSave{State: "unavailable"}
	if len(revision) != 2*sha256.Size || !validLocalCodexArtifactText(text) {
		return result, nil
	}
	parent, name, err := openLocalCodexArtifactParent(root, path)
	if err != nil {
		return result, nil
	}
	defer parent.Close()
	base := filepath.Base(name)
	original, info, err := openLocalCodexArtifact(parent, base, true)
	if err != nil {
		return result, nil
	}
	defer original.Close()
	id, previewable := localCodexArtifactIdentity(original, info)
	if !previewable || id == "" {
		return result, nil
	}
	permissions, editable := localCodexArtifactPermissions(original, info)
	if !editable {
		return result, nil
	}
	oldText, err := localCodexArtifactContents(original, info)
	if errors.Is(err, errLocalCodexArtifactConflict) || err == nil && localCodexArtifactRevision(id, oldText) != revision {
		return LocalCodexArtifactSave{State: "conflict"}, nil
	}
	if err != nil {
		return result, nil
	}
	if !validLocalCodexArtifactText(oldText) {
		return result, nil
	}

	tempName := ".linksense-edit-" + rand.Text()
	temp, err := parent.OpenFile(tempName, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return result, nil
	}
	defer func() {
		// A replaced staging name no longer belongs to this save.
		staged, err := parent.Lstat(tempName)
		if err == nil {
			if actual, err := temp.Stat(); err == nil && os.SameFile(actual, staged) {
				_ = parent.Remove(tempName)
			}
		}
		temp.Close()
	}()
	if runtime.GOOS != "windows" && temp.Chmod(info.Mode().Perm()) != nil {
		return result, nil
	}
	tempInfo, err := temp.Stat()
	if err != nil {
		return result, nil
	}
	newID, previewable := localCodexArtifactIdentity(temp, tempInfo)
	newPermissions, editable := localCodexArtifactPermissions(temp, tempInfo)
	if !previewable || newID == "" || !editable || permissions != newPermissions {
		return result, nil
	}
	if _, err := io.WriteString(temp, text); err != nil {
		return result, nil
	}
	if err := temp.Sync(); err != nil {
		return result, nil
	}
	tempInfo, err = temp.Stat()
	if err != nil {
		return result, nil
	}

	err = admit(func() error {
		if !localCodexArtifactParentCurrent(root, name, parent) {
			return errLocalCodexArtifactConflict
		}
		current, currentInfo, err := openLocalCodexArtifact(parent, base, false)
		if err != nil {
			return errLocalCodexArtifactConflict
		}
		defer current.Close()
		currentText, readErr := localCodexArtifactContents(current, currentInfo)
		currentID, previewable := localCodexArtifactIdentity(current, currentInfo)
		currentPermissions, editable := localCodexArtifactPermissions(current, currentInfo)
		onPath, pathErr := parent.Lstat(base)
		staged, stageErr := parent.Lstat(tempName)
		if readErr != nil || !previewable || !editable || currentPermissions != permissions || currentID != id ||
			localCodexArtifactRevision(id, currentText) != revision || pathErr != nil || !sameLocalCodexArtifact(info, onPath) ||
			stageErr != nil || !sameLocalCodexArtifact(tempInfo, staged) {
			return errLocalCodexArtifactConflict
		}
		if stagedPermissions, ok := localCodexArtifactPermissions(temp, staged); !ok || stagedPermissions != permissions {
			return errLocalCodexArtifactConflict
		}
		// A checked rename prevents partial writes. Filesystems have no
		// compare-and-swap rename against an unrelated external writer.
		if err := parent.Rename(tempName, base); err != nil {
			return errLocalCodexArtifact
		}
		return nil
	})
	switch {
	case err == nil:
		return LocalCodexArtifactSave{State: "saved", Revision: localCodexArtifactRevision(newID, text)}, nil
	case errors.Is(err, errLocalCodexArtifactConflict):
		return LocalCodexArtifactSave{State: "conflict"}, nil
	case errors.Is(err, errLocalCodexBusy):
		return LocalCodexArtifactSave{State: "busy"}, nil
	case errors.Is(err, errLocalCodexArtifact), errors.Is(err, errLocalCodexUnavailable):
		return result, nil
	default:
		return result, err
	}
}

func (d *Desktop) ReadLocalCodexArtifact(ctx context.Context, threadID, path string) (LocalCodexArtifact, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexArtifact, error) {
		root, err := d.localCodexArtifactRoot(ctx, run, threadID)
		if err != nil {
			return LocalCodexArtifact{}, err
		}
		artifact, err := readLocalCodexArtifact(root, path)
		artifact.Editable = artifact.Editable && !run.client.readOnly && d.localCodexAuthorized(run.lease)
		return artifact, err
	})
}

func (d *Desktop) PickLocalCodexArtifact(ctx context.Context, threadID string) (string, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (string, error) {
		root, err := d.localCodexArtifactRoot(ctx, run, threadID)
		if err != nil {
			return "", err
		}
		choices, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: d.mainWindow(), DefaultPath: root})
		if err != nil || len(choices) > 1 {
			return "", errLocalCodexArtifact
		}
		if len(choices) == 0 {
			return "", nil
		}
		parent, name, err := openLocalCodexArtifactParent(root, choices[0])
		if err != nil {
			return "", err
		}
		defer parent.Close()
		info, err := parent.Lstat(filepath.Base(name))
		if err != nil || !info.Mode().IsRegular() {
			return "", errLocalCodexArtifact
		}
		return name, nil
	})
}

func (d *Desktop) SaveLocalCodexArtifact(ctx context.Context, threadID, path, revision, text string) (LocalCodexArtifactSave, error) {
	return withLocalCodex(d, ctx, false, func(callCtx context.Context, run *desktopLocalCodexRun) (LocalCodexArtifactSave, error) {
		end, err := d.beginLocalCodexMutation(run, true)
		if errors.Is(err, errLocalCodexBusy) {
			return LocalCodexArtifactSave{State: "busy"}, nil
		}
		if err != nil {
			return LocalCodexArtifactSave{}, err
		}
		defer end()
		if localCodexArtifactSaveBusy(run.client) {
			return LocalCodexArtifactSave{State: "busy"}, nil
		}
		root, err := d.localCodexArtifactRoot(callCtx, run, threadID)
		if errors.Is(err, errLocalCodexArtifact) {
			return LocalCodexArtifactSave{State: "unavailable"}, nil
		}
		if err != nil {
			return LocalCodexArtifactSave{}, err
		}
		return saveLocalCodexArtifact(root, path, revision, text, func(commit func() error) error {
			return d.admitLocalCodexArtifactSave(callCtx, run, commit)
		})
	})
}

func localCodexArtifactSaveBusy(client *localCodexClient) bool {
	client.mu.Lock()
	defer client.mu.Unlock()
	return len(client.activeTurns) != 0
}

func (d *Desktop) admitLocalCodexArtifactSave(ctx context.Context, run *desktopLocalCodexRun, commit func() error) error {
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return err
	}
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.closed || state.run != run || !state.artifactSaving || run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
		return errLocalCodexUnavailable
	}
	client := run.client
	client.mu.Lock()
	defer client.mu.Unlock()
	if state.updateLease != nil || len(client.activeTurns) != 0 {
		return errLocalCodexBusy
	}
	if run.client.readOnly {
		return errAccountRequired
	}
	d.mu.RLock()
	defer d.mu.RUnlock()
	if err := d.checkCallerLocked(ctx); err != nil {
		return err
	}
	return d.account.withLocalLease(run.lease, false, func() error {
		if ctx.Err() != nil || d.session != session || !session.active() || session.signOutPending.Load() || session.profileInvalid.Load() {
			return errAccountRequired
		}
		return commit()
	})
}

func (d *Desktop) RevealLocalCodexArtifact(ctx context.Context, threadID, path string) error {
	_, err := withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		root, name, err := d.localCodexArtifactPath(ctx, run, threadID, path)
		if err != nil {
			return struct{}{}, err
		}
		result := error(errLocalCodexArtifact)
		mygo.RunOnMain(func() {
			if _, err := localCodexArtifactName(root, name); err != nil {
				result = err
				return
			}
			full := filepath.Join(root, name)
			info, err := os.Lstat(full)
			if err != nil || !info.Mode().IsRegular() {
				return
			}
			if d.checkCaller(ctx) != nil {
				result = errAccountRequired
				return
			}
			session := d.localCodexSession(run.lease, true)
			if session == nil {
				result = errAccountRequired
				return
			}
			result = d.account.withLocalLease(run.lease, true, func() error {
				if ctx.Err() != nil || !session.active() || session.signOutPending.Load() {
					return errAccountRequired
				}
				showItemInFolder(full)
				return nil
			})
		})
		return struct{}{}, result
	})
	return err
}
