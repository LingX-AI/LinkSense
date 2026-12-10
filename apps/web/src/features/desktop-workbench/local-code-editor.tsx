import {
  defaultKeymap,
  history,
  historyField,
  historyKeymap,
} from "@codemirror/commands"
import {
  HighlightStyle,
  LanguageDescription,
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language"
import { languages } from "@codemirror/language-data"
import { gotoLine, openSearchPanel, search, searchKeymap } from "@codemirror/search"
import { Compartment, EditorState, type Extension } from "@codemirror/state"
import { EditorView, getDialog, keymap, lineNumbers } from "@codemirror/view"
import {
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react"
import { useTranslation } from "react-i18next"

export type LocalCodeEditorActions = {
  find: () => void
  goToLine: () => void
  revealLine: (line: number) => void
}

function focusPanelInput(input: HTMLInputElement | null | undefined) {
  input?.focus({ preventScroll: true })
  input?.select()
}

function findInFile(view: EditorView) {
  const opened = openSearchPanel(view)
  focusPanelInput(view.dom.querySelector<HTMLInputElement>(".cm-search input[name=search]"))
  return opened
}

function jumpToLine(view: EditorView) {
  const opened = gotoLine(view)
  const input = getDialog(view, "cm-goto-line")?.dom.querySelector("input")
  input?.setAttribute("aria-label", view.state.phrase("Go to line"))
  focusPanelInput(input)
  return opened
}

const editorSearchKeymap = searchKeymap.map((binding) => {
  if (binding.run === openSearchPanel) return { ...binding, run: findInFile }
  if (binding.run === gotoLine) return { ...binding, run: jumpToLine }
  return binding
})

// Blend CodeMirror's light palette with the app foreground for both themes.
const editorHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((style) =>
    typeof style.color === "string"
      ? {
          ...style,
          color: `color-mix(in srgb, ${style.color} var(--local-code-syntax-strength), var(--foreground))`,
        }
      : style
  )
)

const theme = EditorView.theme({
  "&": { height: "100%", "--local-code-syntax-strength": "75%" },
  ".dark &": { "--local-code-syntax-strength": "25%" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.875rem",
    lineHeight: "1.6",
    overflow: "auto",
    overscrollBehavior: "contain",
  },
  ".cm-content": { padding: "0.75rem 0 1.5rem", caretColor: "currentColor" },
  ".cm-line": { padding: "0 0.75rem" },
  ".cm-gutters": {
    color: "var(--muted-foreground)",
    backgroundColor: "var(--muted)",
    borderColor: "var(--app-divider)",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "currentColor" },
  ".cm-panels": {
    backgroundColor: "var(--muted)",
    color: "var(--foreground)",
    borderColor: "var(--app-divider)",
  },
  ".cm-panel.cm-search, .cm-panel.cm-dialog": { padding: "0.5rem 2rem 0.5rem 0.75rem" },
  ".cm-panel .cm-textfield": {
    maxWidth: "100%",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "0.375rem",
    padding: "0.15rem 0.4rem",
  },
  ".cm-panel .cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "0.375rem",
    minHeight: "1.5rem",
  },
  ".cm-panel [name=close], .cm-panel .cm-dialog-close": {
    minWidth: "1.5rem",
    minHeight: "1.5rem",
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--accent)",
    textDecoration: "underline var(--ring)",
    textUnderlineOffset: "2px",
  },
  ".cm-searchMatch-selected": { outline: "1px solid var(--ring)" },
  "&.cm-focused": { outline: "2px solid var(--ring)", outlineOffset: "-2px" },
  "@media (forced-colors: active)": {
    ".cm-searchMatch": { textDecorationColor: "CanvasText" },
    ".cm-searchMatch-selected, &.cm-focused": { outlineColor: "Highlight" },
  },
})

export default function LocalCodeEditor({
  ref,
  name,
  label,
  initialText,
  lineBreak = "\n",
  previousStateRef,
  readOnly,
  focusOnMount = false,
  onChange,
  onSave,
}: {
  ref: Ref<LocalCodeEditorActions>
  name: string
  label: string
  initialText: () => string
  lineBreak?: "\n" | "\r\n" | "\r"
  previousStateRef?: RefObject<EditorState | null>
  readOnly: boolean
  focusOnMount?: boolean
  onChange?: (text: string) => void
  onSave?: () => void
}) {
  const { t } = useTranslation()
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView>(null)
  const [access] = useState(() => new Compartment())
  const readInitialText = useEffectEvent(initialText)
  const accessMode = useEffectEvent(() => editorAccess(readOnly))
  const shouldFocusOnMount = useEffectEvent(() => focusOnMount)
  const change = useEffectEvent((text: string) => onChange?.(text))
  const save = useEffectEvent(() => onSave?.())

  useImperativeHandle(ref, () => ({
    find: () => { if (viewRef.current) findInFile(viewRef.current) },
    goToLine: () => { if (viewRef.current) jumpToLine(viewRef.current) },
    revealLine: (line) => {
      const view = viewRef.current
      if (!view) return
      const offset = view.state.doc.line(Math.min(line, view.state.doc.lines)).from
      view.dispatch({ selection: { anchor: offset }, effects: EditorView.scrollIntoView(offset, { y: "center" }) })
      view.focus()
    },
  }), [])

  useLayoutEffect(() => {
    if (!host.current) return
    const language = new Compartment()
    const extensions: Extension = [
      theme,
      access.of(accessMode()),
      language.of([]),
      lineNumbers(),
      history(),
      search({ top: true }),
      EditorState.phrases.of({
        Find: t("desktopWorkbench.editor.find"),
        "Go to line": t("desktopWorkbench.editor.goToLine"),
        next: t("desktopWorkbench.editor.search.next"),
        previous: t("desktopWorkbench.editor.search.previous"),
        all: t("desktopWorkbench.editor.search.all"),
        "match case": t("desktopWorkbench.editor.search.matchCase"),
        regexp: t("desktopWorkbench.editor.search.regexp"),
        "by word": t("desktopWorkbench.editor.search.wholeWord"),
        Replace: t("desktopWorkbench.editor.search.replaceText"),
        replace: t("desktopWorkbench.editor.search.replace"),
        "replace all": t("desktopWorkbench.editor.search.replaceAll"),
        "current match": t("desktopWorkbench.editor.search.currentMatch"),
        "on line": t("desktopWorkbench.editor.search.onLine"),
        "replaced match on line $": t("desktopWorkbench.editor.search.replacedOnLine"),
        "replaced $ matches": t("desktopWorkbench.editor.search.replacedMatches"),
        go: t("desktopWorkbench.editor.search.go"),
        close: t("common.close"),
        "Selection deleted": t("desktopWorkbench.editor.selectionDeleted"),
      }),
      syntaxHighlighting(editorHighlightStyle, { fallback: true }),
      EditorView.contentAttributes.of({
        "aria-label": label,
        tabindex: "0",
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
      keymap.of([
        {
          key: "Mod-s",
          run: (editor) => {
            if (!editor.composing) save()
            return true
          },
        },
        ...editorSearchKeymap,
        ...historyKeymap,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of(({ docChanged, state }) => {
        if (docChanged)
          change(state.doc.sliceString(0, state.doc.length, lineBreak))
      }),
    ]
    const restored = previousStateRef?.current
    const fields = { history: historyField }
    const view = new EditorView({
      parent: host.current,
      state: restored
        ? EditorState.fromJSON(restored.toJSON(fields), { extensions }, fields)
        : EditorState.create({ doc: readInitialText(), extensions }),
    })
    viewRef.current = view
    if (previousStateRef) previousStateRef.current = null
    if (shouldFocusOnMount()) view.focus()
    const stopPanelEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && event.defaultPrevented) event.stopPropagation()
    }
    view.dom.addEventListener("keydown", stopPanelEscape)
    let disposed = false
    const syntax = LanguageDescription.matchFilename(languages, name)
    if (syntax)
      void syntax
        .load()
        .then((support) => {
          if (!disposed) view.dispatch({ effects: language.reconfigure(support) })
        })
        .catch(() => {
          // Plain-text editing remains available if syntax support fails to load.
        })
    return () => {
      disposed = true
      if (previousStateRef) previousStateRef.current = view.state
      view.dom.removeEventListener("keydown", stopPanelEscape)
      viewRef.current = null
      view.destroy()
    }
  }, [access, label, lineBreak, name, previousStateRef, t])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: access.reconfigure(editorAccess(readOnly)) })
  }, [access, readOnly])

  return <div ref={host} data-slot="desktop-local-code-editor" className="h-full min-h-0 min-w-0" />
}

function editorAccess(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}
