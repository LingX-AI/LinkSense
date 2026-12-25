import { ToolSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

export const openInAppBrowserToolName = 'open_in_app_browser'

const target = z.string().describe('Element reference from a page snapshot or a unique CSS selector')
const element = z.string().optional().describe('Human-readable element description for approval')
const url = z.string().describe('HTTP or HTTPS page URL')

function defineTool(name: string, description: string, input: z.ZodObject, title?: string, readOnly = false) {
  const tool = ToolSchema.parse({
    name, description,
    inputSchema: z.toJSONSchema(input),
    ...(title ? { annotations: { title, readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: true } } : {}),
  })
  return { tool, input }
}

// Advertise only the arguments implemented by the Electron browser.
const definitions = [
  defineTool(openInAppBrowserToolName,
    'Open an HTTP(S) website in the LinkSense built-in browser. The page keeps running in the background when the browser panel is collapsed; the user can open the panel to view it. Use this when asked to open or browse a website.',
    z.object({ url })),
  defineTool('browser_close', 'Close the current built-in browser tab.', z.object({}), 'Close browser'),
  defineTool('browser_evaluate', 'Evaluate a JavaScript function on the current page or a selected element.', z.object({
    element, target: target.optional(), function: z.string().describe('Function expression accepting an element when a target is supplied'),
  }), 'Evaluate JavaScript'),
  defineTool('browser_find', 'Find matching lines in the current accessibility snapshot and return their context.', z.object({
    text: z.string().optional().describe('Case-insensitive text to find'),
    regex: z.string().optional().describe('Regular expression, optionally with /pattern/flags syntax. Use either text or regex.'),
  }), 'Find in page snapshot', true),
  defineTool('browser_fill_form', 'Fill multiple fields in the current web page.', z.object({
    fields: z.array(z.object({
      element, target, name: z.string().describe('Field name'),
      type: z.enum(['textbox', 'checkbox', 'radio', 'combobox', 'slider']),
      value: z.string().describe('Field value. Use true or false for a checkbox.'),
    })),
  }), 'Fill form'),
  defineTool('browser_press_key', 'Send a keyboard key to the current web page.', z.object({
    key: z.string().describe('Key name or character, for example Enter or ArrowLeft'),
  }), 'Press a key'),
  defineTool('browser_type', 'Type text into an editable page element.', z.object({
    element, target, text: z.string(),
    submit: z.boolean().optional().describe('Press Enter after typing'),
    slowly: z.boolean().optional().describe('Type one character at a time'),
  }), 'Type text'),
  defineTool('browser_navigate', 'Navigate the current LinkSense built-in browser tab to a URL.', z.object({ url }), 'Navigate to a URL'),
  defineTool('browser_navigate_back', 'Navigate back in the current browser tab.', z.object({}), 'Go back'),
  defineTool('browser_take_screenshot', 'Capture the visible page or a specified element and return the image.', z.object({
    element, target: target.optional(), type: z.enum(['png', 'jpeg']).optional(),
  }), 'Take a screenshot', true),
  defineTool('browser_snapshot', 'Capture an accessibility snapshot of the current LinkSense built-in browser page.', z.object({
    target: target.optional(), depth: z.number().optional().describe('Maximum subtree depth'),
  }), 'Page snapshot', true),
  defineTool('browser_click', 'Click an element on the current page.', z.object({
    element, target, doubleClick: z.boolean().optional(), button: z.enum(['left', 'right', 'middle']).optional(),
    modifiers: z.array(z.enum(['Alt', 'Control', 'ControlOrMeta', 'Meta', 'Shift'])).optional(),
  }), 'Click'),
  defineTool('browser_hover', 'Move the pointer over an element.', z.object({ element, target }), 'Hover mouse'),
  defineTool('browser_select_option', 'Select one or more options in a dropdown.', z.object({
    element, target, values: z.array(z.string()),
  }), 'Select option'),
  defineTool('browser_tabs', 'List, create, close, or select tabs in the LinkSense built-in browser.', z.object({
    action: z.enum(['list', 'new', 'close', 'select']),
    index: z.number().optional().describe('Tab index for select or close. Close defaults to the current tab.'),
    url: url.optional().describe('Page URL for a new tab'),
  }), 'Manage tabs'),
  defineTool('browser_wait_for', 'Wait for text to appear, disappear, or for a duration on the current web page.', z.object({
    time: z.number().optional().describe('Wait in seconds, up to 30'),
    text: z.string().optional(), textGone: z.string().optional(),
  }), 'Wait for', true),
]

export const inAppBrowserTools = definitions.map(({ tool }) => tool)

export function parseInAppBrowserToolArguments(name: string, raw: unknown): Record<string, unknown> {
  const definition = definitions.find(({ tool }) => tool.name === name)
  if (!definition) throw new Error(`Unsupported built-in browser tool: ${name}`)
  const parsed = definition.input.safeParse(raw ?? {})
  if (!parsed.success) throw new Error(`Invalid arguments for ${name}`)
  return parsed.data
}
