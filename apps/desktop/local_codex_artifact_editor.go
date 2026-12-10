package main

import (
	"context"
	"errors"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

type localCodexArtifactEditorState string

const (
	artifactEditorClean   localCodexArtifactEditorState = ""
	artifactEditorEditing localCodexArtifactEditorState = "editing"
	artifactEditorDirty   localCodexArtifactEditorState = "dirty"
	artifactEditorSaving  localCodexArtifactEditorState = "saving"
)

var (
	errArtifactEditorCanceled = errors.New("DESKTOP_ARTIFACT_DISCARD_CANCELED")
	errArtifactEditorOpen     = errors.New("DESKTOP_ARTIFACT_EDITOR_OPEN")
	errArtifactEditorSaving   = errors.New("DESKTOP_ARTIFACT_SAVE_IN_PROGRESS")
	showArtifactDiscardDialog = mygo.Dialog.Message
)

// SetLocalCodexArtifactEditorState protects the document before the renderer
// enables input. No file information leaves the editor.
func (d *Desktop) SetLocalCodexArtifactEditorState(ctx context.Context, value string) error {
	editor := localCodexArtifactEditorState(value)
	switch value {
	case "clean":
		editor = artifactEditorClean
	case "editing", "dirty", "saving":
	default:
		return errors.New("VALIDATION_ERROR")
	}
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return err
	}
	lease, authorized := d.account.localLease(editor != artifactEditorSaving)
	if editor != artifactEditorClean && !authorized {
		return errAccountRequired
	}
	result := errLocalCodexUnavailable
	mygo.RunOnMain(func() {
		current, err := d.localCodexCallerSession(ctx)
		switch {
		case err != nil:
			result = err
		case current != session || d.artifactEditorPageGone:
			return
		case editor != artifactEditorClean && mygo.CallerPage(ctx).IsLoading():
			result = errLocalCodexBusy
		default:
			result = d.reportArtifactEditorState(session, editor, lease)
		}
		if result == nil {
			mygo.CallerWindow(ctx).SetDocumentEdited(editor == artifactEditorDirty || editor == artifactEditorSaving)
		}
	})
	return result
}

func (d *Desktop) reportArtifactEditorState(session *sessionTransport, editor localCodexArtifactEditorState, lease accountLease) error {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	d.mu.RLock()
	defer d.mu.RUnlock()
	switch {
	case d.session != session || !session.active() || state.closed || d.quitting.Load():
		return errLocalCodexUnavailable
	case editor == artifactEditorClean:
		state.setArtifactEditorStateLocked(editor, accountLease{})
		return nil
	case session.signOutPending.Load() || session.profileInvalid.Load():
		return errAccountRequired
	case d.artifactConfirming || d.artifactNavigationPending || state.updateLease != nil:
		return errLocalCodexBusy
	}
	return d.account.withLocalLease(lease, editor != artifactEditorSaving, func() error {
		state.setArtifactEditorStateLocked(editor, lease)
		return nil
	})
}

func (state *desktopLocalCodex) setArtifactEditorStateLocked(editor localCodexArtifactEditorState, lease accountLease) {
	if editor == artifactEditorClean {
		lease = accountLease{}
	}
	if state.artifactEditorState != editor || state.artifactEditorOwner.sessionCtx != lease.sessionCtx {
		state.artifactEditorRevision++
	}
	state.artifactEditorState = editor
	state.artifactEditorOwner = lease
}

// A committed navigation cancels the previous document's IPC contexts.
func (d *Desktop) resetArtifactEditorPage(win *mygo.Window, gone bool) {
	if d.mainWindow() != win {
		return
	}
	d.artifactEditorPageGone = gone
	d.artifactNavigationPending = false
	state := &d.localCodex
	state.mu.Lock()
	state.setArtifactEditorStateLocked(artifactEditorClean, accountLease{})
	state.mu.Unlock()
	if !win.IsDestroyed() {
		win.SetDocumentEdited(false)
	}
}

func (d *Desktop) beginArtifactPageNavigation(win *mygo.Window) uint64 {
	d.artifactNavigationRevision++
	revision := d.artifactNavigationRevision
	d.artifactNavigationPending = true
	// MyGo can suppress cancellation callbacks. Stop a stalled navigation
	// before letting this document accept edits again.
	time.AfterFunc(3*time.Second, func() {
		mygo.RunOnMain(func() {
			if d.mainWindow() != win || win.IsDestroyed() ||
				!d.artifactNavigationPending || revision != d.artifactNavigationRevision {
				return
			}
			win.Page().Stop()
			d.finishArtifactPageNavigation(revision)
		})
	})
	return revision
}

func (d *Desktop) finishArtifactPageNavigation(revision uint64) {
	if revision == d.artifactNavigationRevision {
		d.artifactNavigationPending = false
	}
}

func (d *Desktop) artifactEditorState() (localCodexArtifactEditorState, uint64) {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.artifactSaving {
		return artifactEditorSaving, state.artifactEditorRevision
	}
	return state.artifactEditorState, state.artifactEditorRevision
}

// confirmArtifactEditorDeparture runs on the main thread. An open native
// dialog can dispatch another close, quit or renderer call before it returns.
func (d *Desktop) confirmArtifactEditorDeparture(parent *mygo.Window) error {
	editor, revision := d.artifactEditorState()
	switch {
	case d.artifactConfirming:
		return errArtifactEditorCanceled
	case editor == artifactEditorSaving:
		return errArtifactEditorSaving
	case editor == artifactEditorClean:
		return nil
	}

	d.artifactConfirming = true
	defer func() { d.artifactConfirming = false }()
	tx := locales.In(desktopCurrentLocale())
	title := tx.ArtifactUnsavedTitle()
	if editor == artifactEditorEditing {
		title = tx.ArtifactEditorOpenTitle()
	}
	result, err := showArtifactDiscardDialog(mygo.MessageOptions{
		Parent:             parent,
		Type:               mygo.MessageWarning,
		Message:            title,
		Detail:             tx.ArtifactUnsavedDetail(),
		Buttons:            []string{tx.ServerCancel(), tx.ArtifactDiscardChanges()},
		DefaultButton:      0,
		CancelButton:       0,
		DestructiveButtons: []int{1},
	})
	if err != nil || result.Button != 1 {
		return errArtifactEditorCanceled
	}
	if current, latest := d.artifactEditorState(); current == artifactEditorSaving {
		return errArtifactEditorSaving
	} else if current != artifactEditorClean && latest != revision {
		return errArtifactEditorCanceled
	}
	return nil
}

func (d *Desktop) closeMainWindow(event *mygo.CloseEvent, hide func()) {
	if d.quitting.Load() {
		return
	}
	if d.closeToTray {
		event.PreventDefault()
		hide()
		return
	}
	if d.confirmArtifactEditorDeparture(event.Window) != nil {
		event.PreventDefault()
	}
}

// ReloadPage is also used by the sign-in screen, which has no workspace lease.
func (d *Desktop) ReloadPage(ctx context.Context) error {
	if err := d.checkCaller(ctx); err != nil {
		return err
	}
	result := errors.New("DESKTOP_HOST_NOT_READY")
	mygo.RunOnMain(func() { result = d.reloadMainWindow(ctx, false) })
	return result
}

func (d *Desktop) reloadMainWindow(ctx context.Context, ignoreCache bool) error {
	win := d.mainWindow()
	check := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if win == nil || win.IsDestroyed() || d.mainWindow() != win || d.quitting.Load() {
			return errors.New("DESKTOP_HOST_NOT_READY")
		}
		if caller := mygo.CallerPage(ctx); caller != nil && (caller != win.Page() || d.artifactEditorPageGone) {
			return errors.New("DESKTOP_CALLER_FORBIDDEN")
		}
		return nil
	}
	if err := check(); err != nil {
		return err
	}
	if err := d.confirmArtifactEditorDeparture(win); err != nil {
		return err
	}
	if err := check(); err != nil {
		return err
	}
	d.beginArtifactPageNavigation(win)
	if ignoreCache {
		win.Page().ReloadIgnoringCache()
	} else {
		win.Page().Reload()
	}
	return nil
}
