/** One allowlist for the native provider and the local MCP boundary. */
export const computerTools = [
  'desktop_status',
  'desktop_list_apps',
  'desktop_list_windows',
  'desktop_list_displays',
  'desktop_snapshot',
  'desktop_find',
  'desktop_get',
  'desktop_is',
  'desktop_screenshot',
  'desktop_focus_window',
  'desktop_click',
  'desktop_type',
  'desktop_press',
  'desktop_set_value',
  'desktop_select',
  'desktop_scroll',
  'desktop_wait',
  'desktop_skills_get',
]

export const computerPreapprovedTools = new Set(['desktop_status', 'desktop_skills_get'])
