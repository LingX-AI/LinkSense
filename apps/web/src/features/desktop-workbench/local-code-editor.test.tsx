import { EditorView } from "@codemirror/view"
import { supportedLocales } from "@linksense/shared"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { I18nextProvider } from "react-i18next"
import { afterEach, expect, it } from "vitest"

import i18n from "@/i18n"

import LocalCodeEditor from "./local-code-editor"

afterEach(cleanup)

it.each([...supportedLocales, "xx"])(
  "announces deletion of selected text in %s",
  (locale) => {
    const key = "desktopWorkbench.editor.selectionDeleted"
    const expected = i18n.getResource(
      locale === "xx" ? "zh-CN" : locale,
      "translation",
      key
    )
    const label = "example.txt"
    const { container } = render(
      <I18nextProvider i18n={i18n.cloneInstance({ lng: locale })}>
        <LocalCodeEditor
          ref={null}
          name={label}
          label={label}
          initialText={() => "delete selected text"}
          readOnly={false}
        />
      </I18nextProvider>
    )

    const editor = screen.getByRole("textbox", { name: label })
    const view = EditorView.findFromDOM(editor)
    if (!view) throw new Error("Expected a CodeMirror editor")
    act(() => {
      view.focus()
      view.dispatch({ selection: { anchor: 0, head: 7 } })
    })
    fireEvent.keyDown(editor, { key: "Backspace" })
    expect(editor).toHaveTextContent(/^selected text$/u)
    expect(expected).toEqual(expect.any(String))
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent(
      expected
    )
  }
)
