/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The stable surface: the design tokens and interface regions Skein promises
 * to keep working across Firefox ESR updates. Skills and the generated
 * SKILL.md rely on these names. scripts/check-stable-surface.mjs verifies on
 * every upstream merge that everything listed here still exists in the tree.
 *
 * No Gecko dependencies: this file is also imported from Node.
 */

export const SURFACE_VERSION = 1;
export const BASE_VERSION = "153.7.0esr";

/**
 * Skein tokens. A skill declares them (normally on :root); Skein maps each
 * one onto the upstream custom properties in `maps`, so skills never need to
 * know Firefox's internal token names.
 */
export const TOKENS = {
  "--skein-chrome-bg": {
    description: "Background of the window frame: tab strip, title bar area, sidebar launcher.",
    maps: ["--toolbox-background-color", "--toolbox-background-color-inactive"],
  },
  "--skein-chrome-fg": {
    description: "Text and icon colour on the window frame.",
    maps: ["--toolbox-text-color", "--toolbox-text-color-inactive"],
  },
  "--skein-toolbar-bg": {
    description: "Background of the navigation toolbar and bookmarks bar.",
    maps: ["--toolbar-background-color"],
  },
  "--skein-toolbar-fg": {
    description: "Text and icon colour on the navigation toolbar.",
    maps: ["--toolbar-text-color", "--toolbarbutton-icon-fill"],
  },
  "--skein-field-bg": {
    description: "Background of the address bar.",
    maps: ["--toolbar-field-background-color", "--toolbar-field-background-color-focus"],
  },
  "--skein-field-fg": {
    description: "Text colour of the address bar. Must stay readable against --skein-field-bg.",
    maps: ["--toolbar-field-text-color", "--toolbar-field-text-color-focus"],
  },
  "--skein-field-border": {
    description: "Border colour of the address bar.",
    maps: ["--toolbar-field-border-color"],
  },
  "--skein-accent": {
    description: "Accent colour: focus rings, focused address bar border, primary buttons.",
    maps: ["--color-accent-primary", "--focus-outline-color", "--toolbar-field-border-color-focus"],
  },
  "--skein-tab-selected-bg": {
    description: "Background of the selected tab.",
    maps: ["--tab-background-color-selected"],
  },
  "--skein-sidebar-bg": {
    description: "Background of the sidebar.",
    maps: ["--sidebar-background-color"],
  },
  "--skein-sidebar-fg": {
    description: "Text colour of the sidebar.",
    maps: ["--sidebar-text-color"],
  },
  "--skein-panel-bg": {
    description: "Background of menus and panels.",
    maps: ["--panel-background-color"],
  },
  "--skein-panel-fg": {
    description: "Text colour of menus and panels.",
    maps: ["--panel-text-color"],
  },
  "--skein-radius": {
    description: "Corner radius of toolbar buttons and tabs.",
    maps: ["--toolbarbutton-border-radius", "--tab-border-radius"],
  },
  "--skein-topbar-bg": {
    description: "Background of the top bar (the thin bar with the window buttons that drops down when you point at the top edge). Its two curved corners (fillets) follow it. Default: the window frame colour.",
    maps: [],
  },
  "--skein-topbar-fg": {
    description: "Icon colour on the top bar. Set together with --skein-topbar-bg.",
    maps: [],
  },
  "--skein-fillet-radius": {
    description: "Size of the inward curves where the top bar meets the page card and the sidebar (the merged look). 0px gives square corners.",
    maps: [],
  },
};

/**
 * Read-only colours of what is on screen right now: the space's theme, light
 * or dark mode. Skills use them with var() to match the live theme instead of
 * hard-coding a colour sampled from a screenshot. Skills cannot set them.
 */
export const ACTIVE_VARS = {
  "--skein-active-frame": "The window frame colour (behind the sidebar, top bar and page card), tinted by the space.",
  "--skein-active-sidebar-bg": "What the sidebar shows as its background right now.",
  "--skein-active-toolbar-bg": "Background of toolbars and the floating top bar.",
  "--skein-active-fg": "Main text and icon colour on the frame.",
  "--skein-active-muted": "Secondary text colour on the frame.",
  "--skein-active-surface": "Background of floating surfaces: menus, the address bar, the space editor.",
  "--skein-active-line": "Hairline borders between surfaces.",
  "--skein-active-accent": "The active space's colour.",
  "--skein-active-accent-2": "The space theme's second colour.",
  "--skein-active-page-bg": "Background of the page card around web pages.",
};

/**
 * Regions a skill may target with CSS. `kind` mirrors the validator tiers:
 *   normal     anything goes (Skein checks the result on the live window)
 *   shell      move, shape, clip and layer freely; may not be hidden and
 *              may not carry generated text
 *   container  restyle only; cannot be hidden, resized or moved
 *   protected  colours, radius and font only
 * `skein` marks Skein's own interface; `layouts` says when it is on screen.
 */
export const REGIONS = [
  { selector: "#navigator-toolbox", kind: "shell", description: "Everything above the page in the classic layout: tab strip, navigation toolbar, bookmarks bar. With vertical tabs (Skein's default) only the bookmarks bar is left in it, and it drops down under the top bar." },
  { selector: "#TabsToolbar", kind: "normal", description: "Horizontal tab strip toolbar." },
  { selector: "#tabbrowser-tabs", kind: "normal", description: "The tab list (horizontal or vertical)." },
  { selector: ".tabbrowser-tab", kind: "normal", description: "One tab. States: [selected], [pinned], [multiselected], :hover." },
  { selector: ".tab-background", kind: "normal", description: "The painted body of a tab." },
  { selector: ".tab-label", kind: "normal", description: "Tab title text." },
  { selector: "tab-group .tab-group-label", kind: "normal", description: "A folder's name row. The folder is a tab-group element (display: contents, so style its .tab-group-label-container and tabs, not the group). States on tab-group: [collapsed], [skein-folder-depth] (a subfolder; the level, 1 to 3, is also in --skein-folder-depth), [skein-folder-parent] (has subfolders), [skein-folder-hidden] (inside a collapsed folder, out of sight)." },
  { selector: ".tab-icon-image", kind: "normal", description: "Tab favicon." },
  { selector: ".tab-close-button", kind: "normal", description: "Close button inside a tab." },
  { selector: "#tabs-newtab-button", kind: "normal", description: "New-tab button at the end of the tab list." },
  { selector: "#nav-bar", kind: "shell", description: "Navigation toolbar: back, forward, reload and the address bar. In Skein's default layout it sits at the top of the sidebar ([skein-sidebar-toolbar] on the root); in the classic layout it is in #navigator-toolbox. Can be moved and shaped, not hidden." },
  { selector: "#back-button", kind: "normal", description: "Back button." },
  { selector: "#forward-button", kind: "normal", description: "Forward button." },
  { selector: "#stop-reload-button", kind: "normal", description: "Reload / stop button." },
  { selector: "#PanelUI-menu-button", kind: "normal", description: "Application menu button." },
  { selector: "#unified-extensions-button", kind: "normal", description: "Extensions button." },
  { selector: "#PersonalToolbar", kind: "normal", description: "Bookmarks toolbar." },
  { selector: "sidebar-main", kind: "normal", description: "Sidebar launcher (an element named sidebar-main, no id); hosts vertical tabs when enabled. Paint the sidebar background here when the root does NOT have [skein-sidebar-toolbar]." },
  { selector: "#skein-sidebar-footer", kind: "normal", skein: true, description: "Footer row at the bottom of the sidebar in Skein's default layout: the ∴ menu, the space dots and + (new space). A toolbar in the normal flow, so nothing in the sidebar can overlap it." },
  { selector: "#skein-essentials-button", kind: "normal", skein: true, description: "Essentials button (3x3 grid) in the compact sidebar; opens #skein-essentials-panel with every Essential of the space." },
  { selector: "#skein-strip", kind: "normal", skein: true, description: "With horizontal tabs: the narrow column beside the page with the Essentials button and this space's pins (root [skein-strip-open], pref skein.ui.horizontalStrip, toolbar sidebar button)." },
  { selector: "#sidebar-container", kind: "normal", description: "The box around the whole sidebar in Skein's default layout (root has [skein-sidebar-toolbar]): toolbar, space name, Essentials, tabs and footer. Paint the sidebar background here in that layout. In compact mode it is a 52px icon strip; with the sidebar shown on hover it slides in from the edge." },
  { selector: "#sidebar-box", kind: "normal", description: "Sidebar panel (bookmarks, history, ...)." },
  { selector: "#vertical-tabs", kind: "normal", description: "Vertical tab strip container." },
  { selector: "#skein-spaces-widget", kind: "normal", description: "Skein space switcher." },
  { selector: ".skein-space-button", kind: "normal", description: "One space button. States: [selected]. Colour: --skein-space-color." },
  { selector: "#skein-topbar", kind: "normal", skein: true, description: "The top bar: the thin bar at the top of the window, over the page card, with the window buttons (far right) and the sidebar toggle. Hidden above the window until the pointer reaches the top edge, then it drops down. States: :hover or [revealed] (dropped down), root [skein-topbar-pinned] (always shown), root [skein-edge-reveal=\"top\"] (being revealed). Skein checks after every apply that it still hides; if it is stuck on screen the skill is rolled back." },
  { selector: ".skein-topbar-fillet", kind: "normal", skein: true, description: "The two curved corners under the top bar (.start next to the sidebar, .end at the far edge) that join it to the sidebar and the page card. Shape them with --skein-fillet-radius and --skein-topbar-bg." },
  { selector: ".skein-topbar-drag", kind: "normal", skein: true, description: "Empty, draggable part of the top bar (moves the window)." },
  { selector: ".skein-topbar-buttons", kind: "normal", skein: true, description: "Minimise, maximise and close buttons, at the far right of the window (.skein-win-min, .skein-win-max, .skein-win-close)." },
  { selector: ".skein-topbar-sidebar", kind: "normal", skein: true, description: "Show/hide sidebar button at the left of the top bar." },
  { selector: "#skein-space-header", kind: "normal", skein: true, description: "The space name at the top of the sidebar, under the toolbar. Click opens the space menu." },
  { selector: ".skein-footer-tools", kind: "normal", skein: true, description: "Sidebar footer: the ∴ button (.skein-footer-more, opens Home, Notes, Focus, Shortcuts, Private browsing, settings), the space dots and +." },
  { selector: "#skein-media", kind: "normal", skein: true, description: "Media card in the sidebar while something is playing (root [skein-media])." },
  { selector: "#skein-notes", kind: "normal", skein: true, description: "Notes and tasks panel (root [skein-notes-open] while open)." },
  { selector: "#skein-newtab-actions", kind: "normal", skein: true, description: "Quick actions under the floating new-tab bar (root [skein-newtab-mode])." },
  { selector: "#urlbar", kind: "protected", description: "Address bar. Colours, radius and font only." },
  { selector: "#urlbar-input", kind: "protected", description: "Address bar text. Colours and font only." },
  { selector: ".urlbar-background", kind: "protected", description: "Address bar background box. Colours and radius only." },
  { selector: "#identity-box", kind: "protected", description: "Site identity (padlock). Colours only." },
  { selector: "#tabbrowser-tabpanels", kind: "container", description: "The web page area. Cannot be hidden or moved." },
];

/** Root attributes Skein maintains; safe to use in selectors. */
export const ROOT_ATTRIBUTES = [
  { attribute: "skein-space", description: 'Name of the active space, e.g. :root[skein-space="Work"].' },
  { attribute: "skein-sidebar-toolbar", description: "Skein's default layout: vertical tabs, with the toolbar and address bar at the top of the sidebar. Without it the classic toolbar is above the page." },
  { attribute: "skein-compact", description: "Compact sidebar (Ctrl+Alt+C): the sidebar stays on screen as a 52px strip of icons (tabs, pins, the Essentials button); no labels." },
  { attribute: "skein-sidebar-hidden", description: "Show sidebar on hover (Ctrl+Alt+B): the sidebar is tucked away and slides in over the page from the window edge." },
  { attribute: "skein-vertical", description: "Tabs are vertical (in the sidebar)." },
  { attribute: "skein-strip-open", description: "Horizontal tabs with the strip of Essentials and pins open beside the page." },
  { attribute: "skein-has-essentials", description: "The active space has at least one Essential." },
  { attribute: "skein-dragging-tab", description: 'While a tab is dragged: "tab", "pin" or "essential"; the drop zones (#skein-drop-zones) show.' },
  { attribute: "skein-sidebar-end", description: "The sidebar is on the right." },
  { attribute: "skein-edge-reveal", description: 'Set to "top" or "side" while the pointer sits at that window edge and Skein is revealing the top bar or the tucked-away sidebar.' },
  { attribute: "skein-topbar-pinned", description: "The top bar is always shown (pref skein.ui.topBarPinned) instead of dropping down on demand." },
  { attribute: "skein-theme", description: 'The active space\'s theme style: "soft", "vivid", "solid" or "mono".' },
  { attribute: "skein-grain", description: "The active space's theme adds film grain." },
  { attribute: "skein-newtab-mode", description: "The floating new-tab bar is open (Ctrl+T)." },
  { attribute: "skein-notes-open", description: "The notes panel is open." },
  { attribute: "skein-media", description: "Something is playing; the media card is shown." },
  { attribute: "skein-glance-open", description: "A Glance preview is open over the page." },
  { attribute: "skein-motion-off", description: "The user turned interface motion off (skein.ui.motion)." },
  { attribute: "inFullscreen", description: "Firefox's own: the window is fullscreen (F11). The top bar spans the whole width." },
];

/**
 * What each setting a skill may change (SkeinValidator ALLOWED_PREFS) does,
 * in terms of what the user sees. A test keeps this table complete.
 */
export const PREF_DESCRIPTIONS = {
  "sidebar.verticalTabs": "Tabs in a list down the side (true, Skein's default) or in a strip across the top (false).",
  "sidebar.revamp": "Firefox's new sidebar. Needed for tabs down the side; leave it true.",
  "sidebar.position_start": "Sidebar on the left (true) or on the right (false). Prefer layout.json tabs.side.",
  "sidebar.visibility": "How Firefox's own sidebar launcher shows. In Skein's default layout use skein.focus.compact (icon strip) or skein.focus.sidebarHidden (show on hover) instead.",
  "sidebar.main.tools": "Which tools (history, bookmarks, ...) the sidebar launcher offers, comma separated.",
  "browser.uidensity": "Spacing of toolbars and tabs: 0 normal, 1 compact, 2 touch. Prefer layout.json density.",
  "browser.compactmode.show": "Lets Firefox's compact density be chosen in Customize.",
  "browser.toolbars.bookmarks.visibility": "Bookmarks bar: always shown, never shown, or only on new tabs.",
  "browser.tabs.tabMinWidth": "Narrowest a tab gets in the horizontal tab strip, in pixels.",
  "browser.tabs.closeWindowWithLastTab": "Closing the last tab also closes the window.",
  "browser.tabs.insertAfterCurrent": "New tabs open right after the current one instead of at the end.",
  "browser.tabs.groups.enabled": "Tab folders (groups) can be made.",
  "browser.tabs.hoverPreview.enabled": "Pointing at a tab shows a small card with its title.",
  "browser.tabs.hoverPreview.showThumbnails": "The tab hover card also shows a picture of the page.",
  "browser.tabs.inTitlebar": "Tabs and toolbars use the window's title bar area (2) or a separate title bar is drawn (0).",
  "browser.theme.toolbar-theme": "Browser interface colours: 0 dark, 1 light, 2 follow the system.",
  "browser.theme.content-theme": "Colours offered to web pages: 0 dark, 1 light, 2 follow the system.",
  "ui.prefersReducedMotion": "1 asks every animation, in the browser and on pages, to be reduced.",
  "ui.systemUsesDarkTheme": "Overrides whether the system is treated as dark (1) or light (0).",
  "layout.css.prefers-color-scheme.content-override": "Colour scheme web pages see: 0 dark, 1 light, 2 follow the browser, 3 follow the system.",
  "skein.spaces.showLabels": "Space buttons in the sidebar footer show names instead of just dots.",
  "skein.layout.toolbar.position": "Classic layout only: the toolbar above (top) or below (bottom) the page.",
  "skein.ui.zen": "Skein's own layout: the page as a rounded card on the space-tinted frame, the toolbar in the sidebar, the top bar, floating address bar. false gives Firefox's stock look.",
  "skein.ui.topSearchBar": "Puts the toolbar with the address bar back above the page instead of at the top of the sidebar.",
  "skein.ui.topBar": "Turns the top bar on or off. The top bar is the thin bar with the window buttons that drops down when you point at the top edge of the window. It does NOT pin it; see skein.ui.topBarPinned.",
  "skein.ui.topBarPinned": "Keeps the top bar always on screen above the page instead of dropping down on demand. The page moves down to make room.",
  "skein.ui.topBarJoin": "The top bar meets the sidebar and the page card with inward curves, as one shape (true), or floats as a separate rounded bar (false).",
  "skein.ui.edgeReveal": "Pointing at, or leaving the window through, the top or side edge reveals the hidden top bar or tucked-away sidebar.",
  "skein.ui.sidebarUrlbar": "The address field at the top of the sidebar, under the buttons (on by default). Clicking it floats it over the page. Off: the address bar only appears floating over the page (Ctrl+L, Ctrl+T).",
  "skein.ui.urlDomainOnly": "The sidebar's address field shows only the site (example.com) at rest, the whole address once clicked (on by default). Off: it shows the address as Firefox trims it.",
  "skein.ui.tabCloseButton": "Close button on tabs: on hover, always, or never.",
  "skein.ui.newTabTop": "The New Tab row sits at the top of the tab list (true) or after the tabs (false).",
  "skein.ui.sidebarTools": "Shows Firefox's sidebar tool buttons (history, bookmarks) under the tabs.",
  "skein.ui.spaceTint": "The window frame takes the active space's colours. false keeps it neutral grey.",
  "skein.ui.mediaControls": "Shows a media card in the sidebar while something plays.",
  "skein.ui.notes": "Notes and tasks panel (Ctrl+Alt+N) is available.",
  "skein.ui.motion": "Interface animation: smooth, snappy (shorter), or off.",
  "skein.ui.revealDelay": "How long, in milliseconds, the pointer has to rest at an edge before a hidden bar comes out.",
  "skein.ui.homeButton": "Home is offered in the ∴ menu and the new-tab quick actions.",
  "skein.home.clock": "Home page shows the clock widget.",
  "skein.home.tasks": "Home page shows the tasks widget.",
  "skein.home.note": "Home page shows the note widget.",
  "skein.home.focus": "Home page shows the focus timer widget.",
  "skein.home.scope": "Each space has its own Home page (space) or every space shares one (browser).",
  "skein.home.grid": "Widgets on the Home page snap to a grid while you move them.",
  "skein.focus.compact": "Compact sidebar: a 52px strip of icons that stays on screen.",
  "skein.focus.sidebarHidden": "Show sidebar on hover: the sidebar is tucked away and slides in from the window edge.",
  "skein.ui.horizontalStrip": "With horizontal tabs, show the strip of Essentials and pins beside the page.",
  "skein.focus.floatingNewTab": "Ctrl+T opens the floating address bar with quick actions instead of a New Tab page.",
  "skein.glance.altClick": "Alt+click on a link opens it in a Glance preview over the page.",
};

/**
 * Recipes: vetted skills for looks agents are asked for again and again.
 * Each one is validated by the node tests and applied to a live window by the
 * end-to-end tests (integrity and reveal checks included). SKILL.md shows them
 * verbatim. `files` are the skill's files, keyed by name.
 */
export const RECIPES = [
  {
    id: "merged-topbar",
    title: "Top bar merged with the sidebar (Arc/Zen look)",
    when: "The user wants the top bar and sidebar to read as one shape, with curved inner corners.",
    touches: ["css", "layout"],
    files: {
      "layout.json": { topBar: { mode: "reveal", join: true } },
      "chrome.css": `:root {
  --skein-fillet-radius: 14px;
  --skein-topbar-bg: light-dark(#e9e7f0, #1d1b26);
  --skein-topbar-fg: light-dark(#1b1a20, #ece9f2);
}`,
    },
  },
  {
    id: "topbar-shelf",
    title: "Top bar as a separate rounded shelf",
    when: "The user wants the top bar to drop down as its own floating piece with round bottom corners.",
    touches: ["css", "layout"],
    files: {
      "layout.json": { topBar: { join: false } },
      "chrome.css": `#skein-topbar {
  border-end-start-radius: 14px;
  border-end-end-radius: 14px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}`,
    },
  },
  {
    id: "topbar-pinned",
    title: "Top bar always on screen",
    when: "The user wants the window buttons visible all the time instead of on hover.",
    touches: ["layout"],
    files: {
      "layout.json": { topBar: { mode: "pinned" } },
    },
  },
  {
    id: "island-bookmarks",
    title: "Bookmarks bar as a floating island",
    when: "The user wants the bookmarks bar shown, rounded and floating instead of a full-width strip.",
    touches: ["css", "layout"],
    files: {
      "layout.json": { toolbar: { bookmarksBar: "always" } },
      "chrome.css": `#PersonalToolbar {
  margin: 6px 10px;
  padding-inline: 6px;
  border-radius: 12px;
  background-color: var(--skein-active-surface);
  box-shadow: 0 0 0 1px var(--skein-active-line), 0 6px 18px rgba(0, 0, 0, 0.12);
}`,
    },
  },
  {
    id: "sidebar-tint",
    title: "Sidebar with a little more of the space's colour",
    when: "The user wants the sidebar to stand apart from the frame, in every layout and both colour schemes.",
    touches: ["css"],
    files: {
      "chrome.css": `:root[skein-sidebar-toolbar] #sidebar-container,
:root:not([skein-sidebar-toolbar]) sidebar-main {
  background-color: color-mix(in oklab, var(--skein-active-sidebar-bg) 88%, var(--skein-active-accent));
}`,
    },
  },
  {
    id: "shaped-toolbar",
    title: "Toolbar as a rounded card with a hairline under it",
    when: "The user wants the navigation toolbar shaped (shell regions may be moved, shaped and given generated shapes).",
    touches: ["css"],
    files: {
      "chrome.css": `#nav-bar {
  position: relative;
  margin: 4px 6px;
  border-radius: 12px;
  background-color: var(--skein-active-surface);
}

#nav-bar::after {
  content: "";
  position: absolute;
  inset-inline: 12px;
  bottom: -3px;
  height: 1px;
  background: var(--skein-active-line);
}`,
    },
  },
];
