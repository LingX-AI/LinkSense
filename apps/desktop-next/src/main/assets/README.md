# LinkSense desktop icons

The About panel uses the supplied 256 × 256 white-tile artwork in `linksense.png`.
Run `swift scripts/prepare-macos-icons.swift` from `apps/desktop-next` on macOS
to refresh the three native PNGs. The script keeps the original artwork intact.

- Dock and window icons use `macos-icon-1024.png`, with a 100 px transparent
  margin around the 824 px tile. Electron Builder uses this same file to create
  the bundle's ICNS icon.
- The menu bar uses the L silhouette in `tray-template.png` and
  `tray-template@2x.png`. Electron registers both representations explicitly
  so macOS can tint the 18 pt template and select the proper pixel density.

After building the desktop app, run `node scripts/desktop-icons-acceptance.mjs`
from `apps/desktop-next` to check the Dock icon, menu bar, and window actions.
