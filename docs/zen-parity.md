# Zen parity tracker

Zen Browser is a UX reference only: Skein copies no Zen code, styles or assets
(SKEIN_PLAN rule 8). This page lists the behaviours Skein has its own
implementation of, and where Skein goes further.
Each "done" item is covered by `scripts/dev/test_skein.py` unless noted.

## Done

| Feature | How in Skein | Setting / shortcut |
|---|---|---|
| Vertical tabs in a sidebar | Firefox vertical tabs on by default, Zen styling | `sidebar.verticalTabs` |
| Page as a floating card | Rounded content with Zen's shadow and 8px gap | `skein.ui.zen` |
| Address field in the sidebar (single toolbar) | Under the navigation buttons: padlock and the site only (Zen's show-domain-only), copy button on hover; click / Ctrl+L / Ctrl+T / + floats it over the page with the whole address. Skein's own code, without patching Firefox | `skein.ui.sidebarUrlbar`, `skein.ui.urlDomainOnly`, `skein.ui.topSearchBar` (false) |
| Firefox panels in the layout | Bookmarks and history (Ctrl+B, Ctrl+H) as a rounded card beside the page; the bookmarks bar (Ctrl+Shift+B) above the page in the page's column; no menu bar (Alt, F10); Firefox's sidebar fold key (Ctrl+Alt+Z) off | — |
| Empty start | A new window shows the empty page, no stray New Tab | — |
| Floating address bar | Focusing the address field floats it centered over the page | — |
| Menu and sidebar toggle at top left | Browser menu, then the sidebar button, which turns on show-on-hover | sidebar button, `Ctrl+Alt+B` |
| Compact sidebar | A 52px strip of icons that stays on screen: toolbar stacked, tabs and pins as icons, Essentials behind a 3x3 grid button | `Ctrl+Alt+C` |
| Show sidebar on hover | Sidebar glides out while the page widens; hover the edge to glide it back over the page; drag its edge to resize; left or right side | `Ctrl+Alt+B` |
| Horizontal strip | With horizontal tabs, the toolbar's sidebar button opens a strip beside the page with the Essentials button and this space's pins | `skein.ui.horizontalStrip` |
| Floating new-tab bar | `Ctrl+T` / + floats one focused bar with the caret in it (autofill, suggestions, default engine); the page dims; quick actions with their shortcuts (Home, Notes, Split view, New space, Compact sidebar, Show sidebar on hover, Private window, All shortcuts) and key hints sit under it; the pick opens in a new tab | `skein.focus.floatingNewTab` |
| Private browsing | One application: private browsing is a toggle in the ∴ menu, not a second app or Start-menu entry | ⋯ → Private browsing, `Ctrl+Shift+P` |
| Search results like Firefox/Zen | User agent says `Firefox/<version>`, so Google serves its full page (speed test and other widgets) | patch 0005 |
| Essentials | Tiles in their own section at the top of the sidebar, one set per space (a new space starts with none; right-click → Copy to Space / Move to Space); always fit, never scroll (the grid grows); selecting one of another space brings its space; closing one (Ctrl+W, middle click, a bulk close) unloads it; only "Remove from Essentials" takes it out; drop a tab among the tiles or on the "Add to Essentials" drop zone to make it an Essential, drop an Essential among the pins or on "Pin to this space" to make it a pin; an unloaded Essential only dims slightly | right-click → Add to Essentials, drag |
| Pinned tabs | Full rows under a "Pins" divider, one set per space; the row ends in a filled pin (click: unpin) and, on hover, a close button that unloads it and keeps it pinned; "Reset pinned tab" goes back to the pinned address; Unpin makes it an ordinary tab | right-click → Pin, `skein.tabs.keepPinnedOnClose` |
| Close the last tab | Window stays open and shows an empty home page; no stray "New Tab" in the sidebar | `browser.tabs.closeWindowWithLastTab` (false) |
| Recent-tab switching | Quick `Ctrl+Tab` flips to the last tab; hold to see all tabs | `browser.ctrlTab.sortByRecentlyUsed` |
| Glance | Alt+click or right-click → Open in Glance: floating card over a dimmed page; Open as tab / Close / Esc | `skein.glance.altClick` |
| Split view | Firefox's split view with each page as a card | `Ctrl+Alt+V`, tab menu |
| Tab close on hover | Close button on the right, shown on hover | `skein.ui.tabCloseButton` |
| Top bar | Drops down at the top edge over the whole width (top-right corner included); window buttons at the far right; joins the sidebar and the page card as one shape with inward curves and one shadow; revealed by pointer position at the window edge (works behind the Windows resize border), with a short dwell | `skein.ui.topBar`, `skein.ui.topBarJoin`, `skein.ui.topBarPinned`, `skein.ui.edgeReveal`, `skein.ui.revealDelay` |
| Workspaces | Skein Spaces, at the bottom of the sidebar like Zen; never pushed into the >> menu | Spaces widget |
| Workspace indicator | Active space's icon and name above its tabs; the whole control is the click target; click for a switcher of every space with edit, new and delete | — |
| Space creation | A sheet with live preview: name, 170 open-source line icons (Lucide, ISC) with search and categories, 28 colours plus any custom colour, theme (soft, vivid, solid, mono), intensity, second colour, grain, and a container (existing or made on the spot) | ⋯ → New space, space menu → Edit, `about:skein` |
| Space themes | Each space paints the frame with its own gradient, grain and intensity; the Home page follows | space editor |
| Quiet sidebar | 36px tab rows, no pressed look on the sidebar button, no rule above the bottom buttons, extensions button only when needed | `skein.ui.zen` |
| Workspace footer | Its own row at the bottom of the sidebar: one ∴ button (Home, Notes and tasks, Focus, Shortcuts, Private browsing, Compact sidebar, Show sidebar on hover, Edit space, Settings) at the bottom left, space icons centred, + at the end | `skein.ui.sidebarTools` |
| Space icons | Monochrome line icons (Lucide, ISC licence, in-tree; no emoji) | space editor |
| Drag tab to a space | Drop a tab on a space's icon (or on the space name) to move it; hold it there to switch to that space and keep dragging | — |
| New Tab at the top | Under the Essentials and pins | `skein.ui.newTabTop` |
| Empty space | Shows the empty page; closing a space's last tab stays in the space | — |
| Folders | Quiet label with a colour dot and a soft guide line | — |
| Floating address bar | Centred on the page card, also in the compact sidebar | — |
| Menus | Roomier items, 12px corners | `skein.ui.zen` |
| Media controls | Card above the space icons while a background tab plays: title, artist, previous / play-pause / next, mute; click the title to go to the tab | `skein.ui.mediaControls` |

## Better than Zen

- Every layout and theme change can be made by any AI agent through the
  validated customization folder; the `/skein` skill is installed into Claude
  Code, Codex, Antigravity, Gemini CLI, Cursor and `~/.agents` automatically.
- Snapshots and one-click rollback of every customization (`about:skein`).
- A runtime integrity check that rolls back any skill that hides or fakes the
  address bar, padlock or prompts, even in the sidebar layout.
- Privacy mode with proxy kill switch and Tor hand-off.
- The window frame takes a faint tint of the active space's colour
  (`skein.ui.spaceTint`), so you always know where you are.
- Notes, tasks and focus time per space in a panel docked beside the page
  (`Ctrl+Alt+N`), with Markdown paste and export; Zen has no equivalent.
- A keyboard shortcuts sheet (Ctrl+Alt+K) that includes skill bindings.
- A Home page per space with built-in and agent-made widgets (validated
  data, never code). The whole page is the canvas: widgets (the clock too)
  move and resize anywhere, never overlap, never push the page into
  scrolling, and keep a minimum size.
- Agents see what is on screen: `.status.json` reports the live layout,
  apply requests are answered at once (`.skein/apply.py`), a dry run validates
  without applying, a stuck auto-hiding bar is rolled back, and an opt-in
  window preview blanks the page, address and tab titles first.
- `skein.ui.motion` and `skein.ui.revealDelay` tune or switch off every
  animation.
- A skill manager in `about:skein`: per-skill switch, files and validator
  errors with file and line.
- Glance and split view use framed cards; Settings shows no promo banner,
  mascot or Labs pane.

## Next

- Verify every animation on Windows hardware (the cross-built package has
  only been tested on Linux so far).
