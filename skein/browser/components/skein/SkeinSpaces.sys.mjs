/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * SkeinSpaces: switchable workspaces. Each tab belongs to one space; switching
 * spaces shows that space's tabs and hides the rest. Pinned tabs (Essentials)
 * belong to a space too, so every space has its own Essentials. Folders inside a space are upstream tab groups.
 *
 * A space is organizational only. It is NOT a security boundary: isolation
 * comes from the container a space may be bound to (new tabs opened in the
 * space use that container), and the UI must not suggest otherwise.
 *
 * This is Skein's own implementation on top of public tabbrowser APIs
 * (hideTab/showTab, SessionStore custom values). It contains no Zen code.
 */

import { ICONS, ICON_BASE, iconId, iconUrl } from "moz-src:///browser/components/skein/SkeinIcons.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  ContextualIdentityService: "resource://gre/modules/ContextualIdentityService.sys.mjs",
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  SkeinCustomization: "moz-src:///browser/components/skein/SkeinCustomization.sys.mjs",
});

const PREF_LIST = "skein.spaces.list";
const PREF_LABELS = "skein.spaces.showLabels";
const TAB_KEY = "skeinSpace";
const WINDOW_KEY = "skeinSpace";
const HIDDEN_BY = "skein-spaces";
const WIDGET_ID = "skein-spaces-widget";
const TOPIC_CHANGED = "skein-spaces-changed";

/** Named colours a space can use; any #rrggbb works too (custom colour). */
export const SPACE_PALETTE = {
  blue: "#37adff",
  sky: "#5ec8f8",
  cyan: "#22c3d6",
  turquoise: "#00c79a",
  teal: "#14b8a6",
  mint: "#6ee7b7",
  emerald: "#10b981",
  green: "#51cd00",
  lime: "#a3e635",
  yellow: "#ffcb00",
  amber: "#f5a524",
  orange: "#ff9f00",
  peach: "#ffb38a",
  coral: "#ff7a6b",
  red: "#ff613d",
  cherry: "#e5484d",
  rose: "#f43f5e",
  pink: "#ff4bda",
  magenta: "#d946ef",
  purple: "#af51f5",
  violet: "#8b5cf6",
  lavender: "#b4a7f5",
  indigo: "#6366f1",
  navy: "#3b5bdb",
  slate: "#64748b",
  graphite: "#4b5563",
  stone: "#a8a29e",
  sand: "#d6c7a1",
};
/** Kept for callers that list the names. */
export const SPACE_COLORS = Object.keys(SPACE_PALETTE);
const HEX_RE = /^#[0-9a-f]{6}$/i;

/** A palette name or a #rrggbb custom colour; anything else is dropped. */
export function spaceColor(value) {
  if (typeof value !== "string") {
    return "";
  }
  if (Object.hasOwn(SPACE_PALETTE, value)) {
    return value;
  }
  return HEX_RE.test(value) ? value.toLowerCase() : "";
}

export function colorValue(color) {
  return SPACE_PALETTE[color] || (HEX_RE.test(color || "") ? color : SPACE_PALETTE.blue);
}

/** How a space paints the window frame (skein-browser.css, "Theming"). */
export const THEME_STYLES = ["soft", "vivid", "solid", "mono"];
const DEFAULT_THEME = { style: "soft", amount: 60, color2: "", grain: false };

export function spaceTheme(value) {
  const t = value && typeof value === "object" ? value : {};
  const amount = Number.isFinite(t.amount) ? Math.round(Math.min(100, Math.max(0, t.amount))) : DEFAULT_THEME.amount;
  return {
    style: THEME_STYLES.includes(t.style) ? t.style : DEFAULT_THEME.style,
    amount,
    color2: spaceColor(t.color2),
    grain: t.grain === true,
  };
}

const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const EMPTY_URL = "chrome://browser/content/skein/empty.html";
const HOVER_SWITCH_MS = 550;
const ESSENTIAL_KEY = "skeinEssential";
const PINNED_URL_KEY = "skeinPinnedUrl";

/** Space icons are Lucide line icons (SkeinIcons.sys.mjs). */
export const SPACE_ICONS = Object.fromEntries(
  ICONS.map(([id, category]) => [id, { label: id.replace(/-/g, " ").replace(/^./, c => c.toUpperCase()), url: ICON_BASE + id + ".svg", category }])
);

/** A known icon id (ids from earlier versions are upgraded), or "" (the colour dot). */
export function spaceIcon(value) {
  return iconId(value);
}

function newId() {
  return "s" + Math.random().toString(36).slice(2, 10);
}

export const SkeinSpaces = {
  _spaces: null,
  _windows: new WeakMap(),
  _widgetCreated: false,

  /* ----------------------------------------------------------------- data */

  get spaces() {
    if (!this._spaces) {
      let list = [];
      try {
        list = JSON.parse(Services.prefs.getStringPref(PREF_LIST, "[]"));
      } catch (e) {}
      list = Array.isArray(list)
        ? list
            .filter(s => s && typeof s.id === "string" && typeof s.name === "string")
            .map(s => ({
              id: s.id,
              name: s.name.slice(0, 64),
              color: spaceColor(s.color) || "blue",
              containerId: Number.isInteger(s.containerId) && s.containerId > 0 ? s.containerId : 0,
              icon: spaceIcon(s.icon),
              theme: spaceTheme(s.theme),
            }))
        : [];
      if (!list.length) {
        list = [{ id: "home", name: "Home", color: "blue", containerId: 0, icon: "", theme: spaceTheme() }];
      }
      this._spaces = list;
    }
    return this._spaces;
  },

  _save() {
    Services.prefs.setStringPref(PREF_LIST, JSON.stringify(this._spaces));
    for (const win of lazy.BrowserWindowTracker.orderedWindows) {
      this._render(win);
    }
    Services.obs.notifyObservers(null, TOPIC_CHANGED);
  },

  spaceNames() {
    return this.spaces.map(s => s.name);
  },

  getSpace(id) {
    return this.spaces.find(s => s.id === id) || null;
  },

  createSpace(name, { color, containerId = 0, icon = "", theme } = {}) {
    name = String(name).trim().slice(0, 64);
    if (!name) {
      return null;
    }
    const cycle = ["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple"];
    const space = {
      id: newId(),
      name,
      color: spaceColor(color) || cycle[this.spaces.length % cycle.length],
      containerId: Number.isInteger(containerId) && containerId > 0 ? containerId : 0,
      icon: spaceIcon(icon),
      theme: spaceTheme(theme),
    };
    this.spaces.push(space);
    this._save();
    return space;
  },

  updateSpace(id, { name, color, containerId, icon, theme }) {
    const space = this.getSpace(id);
    if (!space) {
      return;
    }
    if (typeof name === "string" && name.trim()) {
      space.name = name.trim().slice(0, 64);
    }
    if (spaceColor(color)) {
      space.color = spaceColor(color);
    }
    if (theme && typeof theme === "object") {
      space.theme = spaceTheme({ ...space.theme, ...theme });
    }
    if (Number.isInteger(containerId) && containerId >= 0) {
      space.containerId = containerId;
    }
    if (typeof icon === "string") {
      space.icon = spaceIcon(icon);
    }
    this._save();
  },

  /** Put a space at another place in the order (spaces manager, drag). */
  moveSpace(id, index) {
    const from = this.spaces.findIndex(s => s.id === id);
    if (from < 0) {
      return;
    }
    const to = Math.max(0, Math.min(this.spaces.length - 1, index));
    if (from === to) {
      return;
    }
    const [space] = this._spaces.splice(from, 1);
    this._spaces.splice(to, 0, space);
    this._save();
  },

  /** Essentials and pins of a space in a window, in order. */
  keptTabs(win, id) {
    if (!win?.gBrowser || !this._windows.get(win)) {
      return [];
    }
    return win.gBrowser.tabs.filter(t => t.pinned && !t.closing && this._tabSpace(win, t) === id);
  },

  /** Delete a space; its tabs move to the first remaining space. */
  deleteSpace(id) {
    if (this.spaces.length <= 1 || !this.getSpace(id)) {
      return false;
    }
    // Which tabs were in it, decided before the space is gone (afterwards
    // they would read as "no space" and follow whatever space is active).
    const members = new Map();
    for (const win of lazy.BrowserWindowTracker.orderedWindows) {
      if (this._windows.get(win)) {
        members.set(win, win.gBrowser.tabs.filter(t => this._tabSpace(win, t) === id));
      }
    }
    this._spaces = this.spaces.filter(s => s.id !== id);
    const fallback = this._spaces[0].id;
    for (const win of lazy.BrowserWindowTracker.orderedWindows) {
      const state = this._windows.get(win);
      if (!state) {
        continue;
      }
      for (const tab of members.get(win) || []) {
        // Its empty page was only a stand-in for the space.
        if (tab.hasAttribute("skein-empty") && !tab.selected && win.gBrowser.tabs.length > 1) {
          win.gBrowser.removeTab(tab, { animate: false });
          continue;
        }
        this._setTabSpace(tab, fallback);
      }
      if (state.active === id) {
        this.switchTo(win, fallback);
      } else {
        this._syncVisibility(win);
      }
    }
    this._save();
    return true;
  },

  /* -------------------------------------------------------------- windows */

  _isEligible(win) {
    return (
      win &&
      !win.closed &&
      win.gBrowser &&
      win.toolbar.visible &&
      // Private windows have one implicit space and the stock layout.
      !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
    );
  },

  browserWindowDelayedStartup(win) {
    if (!this._isEligible(win)) {
      return;
    }
    this._ensureWidget();
    const state = { active: this.spaces[0].id, lastTab: new Map() };
    this._windows.set(win, state);

    const restoreActive = () => {
      let saved = "";
      try {
        saved = lazy.SessionStore.getCustomWindowValue(win, WINDOW_KEY);
      } catch (e) {}
      if (saved && this.getSpace(saved)) {
        state.active = saved;
      }
    };
    restoreActive();

    const container = win.gBrowser.tabContainer;
    container.addEventListener("TabOpen", event => {
      const tab = event.target;
      const activeAtOpen = state.active;
      tab._skeinPending = activeAtOpen;
      // Decide after the opener has finished: session restore attaches the
      // saved space right after creating the tab, and values written during
      // TabOpen are not kept.
      win.setTimeout(() => {
        if (tab.closing || !tab.isConnected || tab._skeinSpace) {
          return;
        }
        let saved = "";
        try {
          saved = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
        } catch (e) {}
        this._setTabSpace(tab, saved && this.getSpace(saved) ? saved : activeAtOpen);
        this._syncVisibility(win);
      }, 0);
    });
    // Closing a space's last tab keeps you in that space (on its empty page)
    // instead of jumping to whatever tab Firefox picks in another space.
    container.addEventListener("TabClose", event => {
      const space = this._tabSpace(win, event.target);
      if (space === state.active && event.target.selected) {
        state.keepSpace = space;
        win.setTimeout(() => (state.keepSpace = null), 0);
      }
    });
    container.addEventListener("TabSelect", event => {
      const tab = event.target;
      const space = this._tabSpace(win, tab);
      if (state.keepSpace && space !== state.keepSpace) {
        const keep = state.keepSpace;
        state.keepSpace = null;
        const stay = win.gBrowser.tabs.find(t => !t.closing && !t.pinned && this._tabSpace(win, t) === keep) || this._placeholderTab(win, keep);
        win.gBrowser.selectedTab = stay;
        return;
      }
      state.lastTab.set(space, tab);
      // Selecting a tab from another space (tab search, "switch to tab")
      // brings its space with it.
      if (space !== state.active) {
        this.switchTo(win, space);
      }
    });
    container.addEventListener("SSTabRestoring", event => {
      const tab = event.target;
      let saved = "";
      try {
        saved = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
      } catch (e) {}
      if (saved && this.getSpace(saved)) {
        tab._skeinSpace = saved;
      }
      this._restoreEssential(tab);
      this._syncVisibility(win);
    });
    win.addEventListener("SSWindowStateReady", () => {
      restoreActive();
      this._syncVisibility(win);
      this._render(win);
    });
    for (const type of ["TabGroupCreate", "TabGrouped", "TabUngrouped", "TabMove"]) {
      container.addEventListener(type, () => this._syncGroups(win));
    }

    for (const tab of win.gBrowser.tabs) {
      if (!tab._skeinSpace) {
        this._setTabSpace(tab, this._tabSpace(win, tab));
      }
    }
    this._installTabMenu(win);
    this._initPinned(win);
    this._syncVisibility(win);
    this._render(win);
  },

  browserWindowUnload(win) {
    this._windows.delete(win);
  },

  activeSpace(win) {
    const state = this._windows.get(win);
    return state ? this.getSpace(state.active) || this.spaces[0] : null;
  },

  /** Name of the window's active space, or undefined for windows without spaces. */
  activeSpaceName(win) {
    return this.activeSpace(win)?.name;
  },

  /** Container for a brand-new tab opened by the user in this window (0 = none). */
  containerForNewTab(win) {
    const space = this.activeSpace(win);
    if (!space?.containerId) {
      return 0;
    }
    // The container may have been deleted since the space was bound to it.
    return lazy.ContextualIdentityService.getPublicIdentityFromId(space.containerId) ? space.containerId : 0;
  },

  _tabSpace(win, tab) {
    if (tab._skeinSpace && this.getSpace(tab._skeinSpace)) {
      return tab._skeinSpace;
    }
    let saved = "";
    try {
      saved = lazy.SessionStore.getCustomTabValue(tab, TAB_KEY);
    } catch (e) {}
    if (saved && this.getSpace(saved)) {
      tab._skeinSpace = saved;
      return saved;
    }
    // Not assigned yet (still opening): the space it was opened in.
    if (tab._skeinPending && this.getSpace(tab._skeinPending)) {
      return tab._skeinPending;
    }
    // Its space is gone: it settles in the first space for good, instead of
    // following whichever space is shown.
    if ((tab._skeinSpace || saved) && this.spaces[0]) {
      this._setTabSpace(tab, this.spaces[0].id);
      return this.spaces[0].id;
    }
    return this._windows.get(win)?.active || this.spaces[0].id;
  },

  _setTabSpace(tab, id) {
    tab._skeinSpace = id;
    try {
      lazy.SessionStore.setCustomTabValue(tab, TAB_KEY, id);
    } catch (e) {}
  },

  _syncVisibility(win) {
    const state = this._windows.get(win);
    if (!state) {
      return;
    }
    const gBrowser = win.gBrowser;
    for (const tab of gBrowser.tabs) {
      if (tab.closing) {
        continue;
      }
      const space = this._tabSpace(win, tab);
      // Pinned tabs cannot be hidden by tabbrowser; Skein's style hides them.
      // Essentials and pins both belong to one space.
      tab.toggleAttribute("skein-space-hidden", tab.pinned && space !== state.active);
      if (tab.pinned || space === state.active) {
        // Only un-hide what Skein hid; extensions may hide tabs too.
        if (tab.hidden && tab._skeinHidden) {
          gBrowser.showTab(tab);
        }
        tab._skeinHidden = false;
      } else if (!tab.hidden) {
        gBrowser.hideTab(tab, HIDDEN_BY);
        tab._skeinHidden = tab.hidden;
      } else if (lazy.SessionStore.getCustomTabValue(tab, "hiddenBy") === HIDDEN_BY) {
        tab._skeinHidden = true;
      }
    }
    this._syncGroups(win);
    this._syncPinnedMarks(win);
  },

  /** Marks for the style: where the pins start (the "Pins" divider) and
   * whether the space has Essentials. */
  _syncPinnedMarks(win) {
    let first = null;
    let essentials = 0;
    for (const tab of win.gBrowser.tabs) {
      if (!tab.pinned || tab.closing || tab.hasAttribute("skein-space-hidden")) {
        tab.removeAttribute("skein-first-pin");
        continue;
      }
      if (this.isEssential(tab)) {
        essentials++;
        tab.removeAttribute("skein-first-pin");
      } else if (!first) {
        first = tab;
        tab.setAttribute("skein-first-pin", "");
      } else {
        tab.removeAttribute("skein-first-pin");
      }
      if (!this.isEssential(tab)) {
        this._ensurePinButton(win, tab);
      }
    }
    win.document.documentElement.toggleAttribute("skein-has-essentials", essentials > 0);
    win.dispatchEvent(new win.CustomEvent("SkeinPinsChanged"));
  },

  /** A pin's row ends in a filled pin: click it to unpin. (Its close
   * button unloads the page and keeps the pin.) */
  _ensurePinButton(win, tab) {
    const content = tab.querySelector(".tab-content");
    if (!content || content.querySelector(".skein-pin-button")) {
      return;
    }
    const doc = win.document;
    const button = doc.createXULElement("image");
    button.className = "skein-pin-button";
    button.setAttribute("role", "button");
    button.setAttribute("tooltiptext", "Unpin");
    button.setAttribute("aria-label", "Unpin");
    const close = content.querySelector(".tab-close-button");
    if (close) {
      close.before(button);
    } else {
      content.append(button);
    }
    button.addEventListener("mousedown", e => e.stopPropagation());
    button.addEventListener("click", e => {
      e.stopPropagation();
      if (e.button !== 0) {
        return;
      }
      // The outlined pin left behind for a moment pins it back.
      if (!tab.pinned) {
        if (tab.hasAttribute("skein-just-unpinned")) {
          tab.removeAttribute("skein-just-unpinned");
          this.makePin(win, tab);
        }
        return;
      }
      tab.setAttribute("skein-just-unpinned", "");
      win.clearTimeout(tab._skeinUnpinTimer);
      tab._skeinUnpinTimer = win.setTimeout(() => tab.removeAttribute("skein-just-unpinned"), 2400);
      win.gBrowser.unpinTab(tab);
    });
  },

  /** Hide tab groups (folders) that only contain tabs of other spaces. */
  _syncGroups(win) {
    const state = this._windows.get(win);
    if (!state) {
      return;
    }
    for (const group of win.gBrowser.tabGroups || []) {
      const tabs = group.tabs || [];
      const foreign = !!tabs.length && tabs.every(t => !t.pinned && this._tabSpace(win, t) !== state.active);
      group.toggleAttribute("skein-space-hidden", foreign);
    }
  },

  switchTo(win, id) {
    const state = this._windows.get(win);
    const space = this.getSpace(id);
    if (!state || !space) {
      return;
    }
    const gBrowser = win.gBrowser;
    if (state.active !== id) {
      const from = this.spaces.findIndex(s => s.id === state.active);
      const to = this.spaces.findIndex(s => s.id === id);
      const root = win.document.documentElement;
      root.setAttribute("skein-space-switch", to > from ? "next" : "prev");
      win.clearTimeout(state.switchTimer);
      state.switchTimer = win.setTimeout(() => root.removeAttribute("skein-space-switch"), 260);
    }
    state.previous = state.active;
    state.active = id;
    try {
      lazy.SessionStore.setCustomWindowValue(win, WINDOW_KEY, id);
    } catch (e) {}

    const selected = gBrowser.selectedTab;
    if (this._tabSpace(win, selected) !== id) {
      const inSpace = gBrowser.tabs.filter(t => !t.closing && !t.pinned && !t.hasAttribute("skein-glance") && this._tabSpace(win, t) === id);
      let target = state.lastTab.get(id);
      if (!target || target.closing || !target.isConnected || this._tabSpace(win, target) !== id) {
        target = inSpace[inSpace.length - 1];
      }
      if (!target) {
        target = this._placeholderTab(win, id);
      }
      if (target.hidden) {
        gBrowser.showTab(target);
        target._skeinHidden = false;
      }
      gBrowser.selectedTab = target;
    }
    this._syncVisibility(win);
    this._render(win);
    lazy.SkeinCustomization.onSpaceChanged(win);
    win.dispatchEvent(new win.CustomEvent("SkeinSpaceChanged", { detail: { id } }));
  },

  switchToIndex(win, index) {
    const space = this.spaces[index];
    if (space) {
      this.switchTo(win, space.id);
    }
  },

  cycle(win, delta) {
    const state = this._windows.get(win);
    if (!state) {
      return;
    }
    const i = this.spaces.findIndex(s => s.id === state.active);
    const next = this.spaces[(i + delta + this.spaces.length) % this.spaces.length];
    this.switchTo(win, next.id);
  },

  moveTabsToSpace(win, tabs, id) {
    const state = this._windows.get(win);
    if (!state || !this.getSpace(id)) {
      return;
    }
    const gBrowser = win.gBrowser;
    tabs = tabs.filter(t => !t.closing);
    for (const tab of tabs) {
      this._setTabSpace(tab, id);
      // A folder belongs to one space; leaving the space leaves the folder.
      if (tab.group && id !== state.active) {
        gBrowser.ungroupTab(tab);
      }
    }
    if (id !== state.active && tabs.includes(gBrowser.selectedTab)) {
      const stay = gBrowser.tabs.find(t => !t.closing && !tabs.includes(t) && this._tabSpace(win, t) === state.active);
      gBrowser.selectedTab = stay || gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL, { userContextId: this.containerForNewTab(win) });
    }
    this._syncVisibility(win);
  },

  /** A space with no tabs shows the calm empty page (hidden from the tab
   * list) rather than a New Tab page that grabs the address bar. */
  _placeholderTab(win, id) {
    const zen = Services.prefs.getBoolPref("skein.ui.zen", true);
    const tab = win.gBrowser.addTrustedTab(zen ? EMPTY_URL : win.BROWSER_NEW_TAB_URL, {
      userContextId: this.containerForNewTab(win),
      skipAnimation: true,
    });
    if (zen) {
      tab.setAttribute("skein-empty", "true");
    }
    this._setTabSpace(tab, id);
    return tab;
  },

  /* ---------------------------------------------------- essentials, pins */

  /*
   * Two kinds of kept tabs, both Firefox pinned tabs underneath (so "close
   * other tabs" and friends leave them alone):
   *  - Essentials: tiles at the top of the sidebar, one set per space.
   *    Closing one unloads it; it stays. It only leaves through "Remove from
   *    Essentials". There is no "Unpin" for an Essential.
   *  - Pins: rows under the Essentials, one set per space. Closing one
   *    unloads it; "Reset pinned tab" goes back to the address it was pinned
   *    with; "Unpin" makes it an ordinary tab again (it leaves the pinned
   *    area).
   */

  isEssential(tab) {
    return !!tab?.pinned && tab.hasAttribute("skein-essential");
  },

  _restoreEssential(tab) {
    let saved = "";
    try {
      saved = lazy.SessionStore.getCustomTabValue(tab, ESSENTIAL_KEY);
    } catch (e) {}
    tab.toggleAttribute("skein-essential", saved === "1");
  },

  /** Make tabs Essentials (on) or ordinary tabs of the active space (off). */
  setEssential(win, tabs, on) {
    const gBrowser = win.gBrowser;
    for (const tab of tabs.filter(t => !t.closing && !t.hasAttribute("skein-empty") && !t.hasAttribute("skein-glance"))) {
      if (on) {
        if (!tab.pinned) {
          gBrowser.pinTab(tab);
        }
        tab.setAttribute("skein-essential", "");
        try {
          lazy.SessionStore.setCustomTabValue(tab, ESSENTIAL_KEY, "1");
        } catch (e) {}
        this._setTabSpace(tab, this._tabSpace(win, tab));
        // Essentials come first, pins after them.
        const essentials = gBrowser.tabs.filter(t => t !== tab && this.isEssential(t)).length;
        if (tab._tPos !== essentials) {
          gBrowser.moveTabTo(tab, { tabIndex: essentials });
        }
      } else {
        tab.removeAttribute("skein-essential");
        try {
          lazy.SessionStore.deleteCustomTabValue(tab, ESSENTIAL_KEY);
        } catch (e) {}
        this._setTabSpace(tab, this.activeSpace(win)?.id || this.spaces[0].id);
        gBrowser.unpinTab(tab);
      }
    }
    this._syncVisibility(win);
  },

  /** Keep a tab as a pin of the active space (from a tab or an Essential). */
  makePin(win, tab) {
    const gBrowser = win.gBrowser;
    if (!tab || tab.closing || tab.hasAttribute("skein-empty") || tab.hasAttribute("skein-glance")) {
      return;
    }
    const wasEssential = this.isEssential(tab);
    if (wasEssential) {
      tab.removeAttribute("skein-essential");
      try {
        lazy.SessionStore.deleteCustomTabValue(tab, ESSENTIAL_KEY);
      } catch (e) {}
    }
    this._setTabSpace(tab, this._windows.get(win)?.active || this.spaces[0].id);
    if (!tab.pinned) {
      gBrowser.pinTab(tab);
    } else {
      const essentials = gBrowser.tabs.filter(t => this.isEssential(t)).length;
      if (tab._tPos < essentials) {
        gBrowser.moveTabTo(tab, { tabIndex: essentials });
      }
    }
    if (!this._pinnedUrl(tab) && tab.linkedBrowser?.currentURI?.spec) {
      try {
        lazy.SessionStore.setCustomTabValue(tab, PINNED_URL_KEY, tab.linkedBrowser.currentURI.spec);
      } catch (e) {}
    }
    this._syncVisibility(win);
  },

  /**
   * Copy an Essential or pin into another space (it opens there unloaded, as
   * the same kind), or move it there.
   */
  copyKeptToSpace(win, tab, id, { move = false } = {}) {
    if (!tab?.pinned || tab.closing || !this.getSpace(id) || this._tabSpace(win, tab) === id) {
      return null;
    }
    const gBrowser = win.gBrowser;
    const essential = this.isEssential(tab);
    if (move) {
      this._setTabSpace(tab, id);
      if (tab.selected) {
        const state = this._windows.get(win);
        const stay = gBrowser.tabs.find(t => !t.closing && t !== tab && !t.pinned && this._tabSpace(win, t) === state.active);
        gBrowser.selectedTab = stay || this._placeholderTab(win, state.active);
      }
      this._syncVisibility(win);
      return tab;
    }
    const url = this._pinnedUrl(tab) || tab.linkedBrowser?.currentURI?.spec;
    if (!url) {
      return null;
    }
    const copy = gBrowser.addTrustedTab(url, {
      userContextId: tab.userContextId,
      skipAnimation: true,
      createLazyBrowser: true,
      lazyTabTitle: tab.label,
      inBackground: true,
    });
    copy._skeinPending = id;
    this._setTabSpace(copy, id);
    if (essential) {
      this.setEssential(win, [copy], true);
      this._setTabSpace(copy, id);
    } else {
      gBrowser.pinTab(copy);
    }
    try {
      lazy.SessionStore.setCustomTabValue(copy, PINNED_URL_KEY, url);
    } catch (e) {}
    this._syncVisibility(win);
    return copy;
  },

  _pinnedUrl(tab) {
    try {
      return lazy.SessionStore.getCustomTabValue(tab, PINNED_URL_KEY) || "";
    } catch (e) {
      return "";
    }
  },

  /** A pin goes back to the address it was pinned with. */
  resetPinned(win, tab) {
    const url = this._pinnedUrl(tab);
    if (!tab.pinned || !url) {
      return;
    }
    tab.linkedBrowser.fixupAndLoadURIString(url, {
      triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({ userContextId: tab.userContextId }),
    });
  },

  /** Close on an Essential or a pin: switch away and unload it; it stays. */
  _unloadKept(win, tab) {
    const gBrowser = win.gBrowser;
    if (tab.selected) {
      const state = this._windows.get(win);
      const others = gBrowser.visibleTabs.filter(t => t !== tab && !t.closing && !t.pinned && !t.hasAttribute("skein-glance"));
      others.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      gBrowser.selectedTab = others[0] || this._placeholderTab(win, state?.active || this.spaces[0].id);
    }
    win.setTimeout(() => {
      if (!tab.closing && tab.isConnected && !tab.selected && tab.linkedPanel) {
        gBrowser.discardBrowser(tab, true);
      }
    }, 0);
  },

  _initPinned(win) {
    const gBrowser = win.gBrowser;
    const container = gBrowser.tabContainer;
    for (const tab of gBrowser.tabs) {
      if (tab.pinned) {
        this._restoreEssential(tab);
      }
    }
    // Before pins existed every pinned tab was an Essential: keep them so.
    if (!Services.prefs.getBoolPref("skein.tabs.essentialsMigrated", false)) {
      Services.prefs.setBoolPref("skein.tabs.essentialsMigrated", true);
      const pinned = gBrowser.tabs.filter(t => t.pinned);
      if (pinned.length) {
        this.setEssential(win, pinned, true);
      }
    }
    container.addEventListener("TabPinned", e => {
      const tab = e.target;
      win.setTimeout(() => {
        if (!tab.pinned || tab.closing) {
          return;
        }
        if (!this._pinnedUrl(tab)) {
          const spec = tab.linkedBrowser?.currentURI?.spec;
          if (spec && !spec.startsWith("about:blank")) {
            try {
              lazy.SessionStore.setCustomTabValue(tab, PINNED_URL_KEY, spec);
            } catch (err) {}
          }
        }
        // Dragged in among the Essential tiles: it is an Essential.
        // "Pin Tab" adds after every pinned tab, so it stays a pin.
        const tiles = gBrowser.tabs.filter(t => t !== tab && this.isEssential(t)).length;
        if (!this.isEssential(tab) && tiles && tab._tPos < tiles) {
          this.setEssential(win, [tab], true);
          return;
        }
        // A new pin belongs to the space it was pinned in.
        if (!this.isEssential(tab)) {
          this._setTabSpace(tab, this._tabSpace(win, tab));
          const essentials = gBrowser.tabs.filter(t => this.isEssential(t)).length;
          if (tab._tPos < essentials) {
            gBrowser.moveTabTo(tab, { tabIndex: essentials });
          }
        }
        this._syncVisibility(win);
      }, 0);
    });
    // Reordering inside the pinned area: a pin dropped among the tiles
    // becomes an Essential; an Essential dropped among the pins becomes a pin
    // of the active space.
    container.addEventListener("TabMove", e => {
      const tab = e.target;
      if (!tab.pinned || tab.closing) {
        return;
      }
      win.setTimeout(() => {
        if (!tab.pinned || tab.closing || !tab.isConnected) {
          return;
        }
        const tiles = gBrowser.tabs.filter(t => t !== tab && this.isEssential(t)).length;
        if (!this.isEssential(tab) && tiles && tab._tPos < tiles) {
          this.setEssential(win, [tab], true);
        } else if (this.isEssential(tab) && tab._tPos > tiles) {
          tab.removeAttribute("skein-essential");
          try {
            lazy.SessionStore.deleteCustomTabValue(tab, ESSENTIAL_KEY);
            if (!this._pinnedUrl(tab) && tab.linkedBrowser?.currentURI?.spec) {
              lazy.SessionStore.setCustomTabValue(tab, PINNED_URL_KEY, tab.linkedBrowser.currentURI.spec);
            }
          } catch (err) {}
          this._setTabSpace(tab, this._windows.get(win)?.active || this.spaces[0].id);
          this._syncVisibility(win);
        }
      }, 0);
    });
    container.addEventListener("TabUnpinned", e => {
      const tab = e.target;
      tab.removeAttribute("skein-essential");
      try {
        lazy.SessionStore.deleteCustomTabValue(tab, ESSENTIAL_KEY);
        lazy.SessionStore.deleteCustomTabValue(tab, PINNED_URL_KEY);
      } catch (err) {}
      if (this._tabSpace(win, tab) !== this._windows.get(win)?.active) {
        this._setTabSpace(tab, this._windows.get(win)?.active || this.spaces[0].id);
      }
      this._syncVisibility(win);
    });
    // Closing (Ctrl+W, the close button, middle click) keeps both kinds and
    // unloads them. "Close Tab" from the tab menu still closes for real.
    // Bulk closes (Close Tab on a selection, Close Duplicate Tabs, an add-on)
    // unload Essentials instead: they only leave through "Remove from
    // Essentials". Pins in a bulk close do close.
    let bulk = 0;
    const removeTabs = gBrowser.removeTabs;
    gBrowser.removeTabs = function (tabs, ...rest) {
      if (tabs && !win.closed && Services.prefs.getBoolPref("skein.tabs.keepPinnedOnClose", true)) {
        const list = [...tabs];
        const kept = list.filter(t => SkeinSpaces.isEssential(t) && !t.closing);
        if (kept.length) {
          kept.forEach(t => SkeinSpaces._unloadKept(win, t));
          tabs = list.filter(t => !kept.includes(t));
          if (!tabs.length) {
            return undefined;
          }
        }
      }
      bulk++;
      try {
        return removeTabs.call(this, tabs, ...rest);
      } finally {
        bulk--;
      }
    };
    // Ctrl+W on a kept tab: Firefox would jump to the first unpinned tab,
    // which may belong to another space.
    const commands = win.BrowserCommands;
    if (commands?.closeTabOrWindow) {
      const close = commands.closeTabOrWindow;
      commands.closeTabOrWindow = function (event) {
        const tab = gBrowser.selectedTab;
        if (tab.pinned && !gBrowser.multiSelectedTabsCount && Services.prefs.getBoolPref("skein.tabs.keepPinnedOnClose", true)) {
          SkeinSpaces._unloadKept(win, tab);
          return;
        }
        return close.call(this, event);
      };
    }
    const removeTab = gBrowser.removeTab;
    gBrowser.removeTab = function (tab, params = {}) {
      if (
        tab?.pinned &&
        !tab.closing &&
        !bulk &&
        (params.isUserTriggered || params.triggeringEvent) &&
        Services.prefs.getBoolPref("skein.tabs.keepPinnedOnClose", true) &&
        !win.closed
      ) {
        SkeinSpaces._unloadKept(win, tab);
        return;
      }
      return removeTab.call(this, tab, params);
    };
  },

  /* ------------------------------------------------------------------- UI */

  _ensureWidget() {
    if (this._widgetCreated) {
      return;
    }
    this._widgetCreated = true;
    Services.prefs.addObserver(PREF_LABELS, () => {
      for (const win of lazy.BrowserWindowTracker.orderedWindows) {
        this._render(win);
      }
    });
    lazy.CustomizableUI.createWidget({
      id: WIDGET_ID,
      type: "custom",
      defaultArea: lazy.CustomizableUI.AREA_NAVBAR,
      removable: true,
      onBuild: doc => {
        const item = doc.createXULElement("toolbaritem");
        item.id = WIDGET_ID;
        item.className = "chromeclass-toolbar-additional";
        item.setAttribute("label", "Spaces");
        item.setAttribute("tooltiptext", "Spaces");
        item.setAttribute("removable", "true");
        const list = doc.createXULElement("hbox");
        list.className = "skein-spaces-list";
        list.setAttribute("role", "tablist");
        list.setAttribute("aria-label", "Spaces");
        // Home, notes and tasks, focus and shortcuts live in one menu that
        // opens from the bottom-left corner, so the footer stays quiet.
        const more = doc.createXULElement("toolbarbutton");
        more.className = "skein-footer-more toolbarbutton-1";
        more.setAttribute("label", "More");
        more.setAttribute("tooltiptext", "Home, notes, focus, shortcuts and more");
        more.setAttribute("aria-haspopup", "menu");
        more.addEventListener("command", () => this._openMoreMenu(doc.defaultView, more));
        const tools = doc.createXULElement("hbox");
        tools.className = "skein-footer-tools";
        tools.append(more);
        item.appendChild(tools);
        item.appendChild(list);
        const add = doc.createXULElement("toolbarbutton");
        add.className = "skein-space-add toolbarbutton-1";
        add.setAttribute("label", "+");
        add.setAttribute("tooltiptext", "New space");
        add.addEventListener("command", () => this.promptNewSpace(doc.defaultView));
        item.appendChild(add);
        doc.defaultView.setTimeout(() => {
          this._render(doc.defaultView);
          const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
          SkeinFocus._layout(doc.defaultView);
        }, 0);
        return item;
      },
    });
  },

  /** The footer's ⋯ menu, opening upwards from the bottom-left corner. */
  _openMoreMenu(win, anchor) {
    const doc = win.document;
    doc.getElementById("skein-more-menu")?.remove();
    const popup = doc.createXULElement("menupopup");
    popup.id = "skein-more-menu";
    const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
    const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
    const mac = Services.appinfo.OS === "Darwin";
    const keys = k => (mac ? k.replace("Ctrl+Alt+", "⌃⌥").replace("Ctrl+", "⌘") : k);
    const item = (id, label, icon, handler, { accel = "", type = "", checked = false, disabled = false } = {}) => {
      const node = doc.createXULElement("menuitem");
      node.id = id;
      node.setAttribute("label", label);
      if (type) {
        node.setAttribute("type", type);
        node.toggleAttribute("checked", checked);
      } else if (icon) {
        node.className = "menuitem-iconic";
        node.setAttribute("image", icon);
      }
      if (accel) {
        node.setAttribute("acceltext", keys(accel));
      }
      node.disabled = disabled;
      node.addEventListener("command", handler);
      popup.appendChild(node);
      return node;
    };
    const sep = () => popup.appendChild(doc.createXULElement("menuseparator"));
    const notesOn = Services.prefs.getBoolPref("skein.ui.notes", true);
    const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    if (Services.prefs.getBoolPref("skein.ui.homeButton", true) && !isPrivate) {
      item("skein-more-home", "Home", ICON_BASE + "house.svg", () => SkeinFocus.goHome(win));
    }
    if (notesOn) {
      item("skein-more-notes", "Notes and tasks", ICON_BASE + "notebook-pen.svg", () => win.SkeinNotesPanel?.toggle(true), { accel: "Ctrl+Alt+N" });
      const session = SkeinNotes.session;
      if (session) {
        const left = Math.max(1, Math.ceil((session.endsAt - Date.now()) / 60000));
        item("skein-more-focus", `Stop focus (${left} min left)`, ICON_BASE + "hourglass.svg", () => SkeinNotes.stopSession());
      } else {
        item("skein-more-focus", "Start focus, 25 min", ICON_BASE + "hourglass.svg", () =>
          SkeinNotes.startSession(25, isPrivate ? "" : this.activeSpace(win)?.id || "")
        );
      }
    }
    item("skein-more-shortcuts", "Keyboard shortcuts", "chrome://browser/content/skein/keyboard.svg", () => win.SkeinShortcuts?.toggle(true), {
      accel: "Ctrl+Alt+K",
    });
    sep();
    item("skein-more-private", "Private browsing", "", () => SkeinFocus.togglePrivate(win), {
      type: "checkbox",
      checked: isPrivate,
      accel: isPrivate ? "" : "Ctrl+Shift+P",
    });
    if (Services.prefs.getBoolPref("sidebar.verticalTabs", false)) {
      item("skein-more-compact", "Compact sidebar", "", () => Services.prefs.setBoolPref("skein.focus.compact", !Services.prefs.getBoolPref("skein.focus.compact", false)), {
        type: "checkbox",
        checked: Services.prefs.getBoolPref("skein.focus.compact", false),
        accel: "Ctrl+Alt+C",
      });
      item("skein-more-hover", "Show sidebar on hover", "", () => Services.prefs.setBoolPref("skein.focus.sidebarHidden", !Services.prefs.getBoolPref("skein.focus.sidebarHidden", false)), {
        type: "checkbox",
        checked: Services.prefs.getBoolPref("skein.focus.sidebarHidden", false),
        accel: "Ctrl+Alt+B",
      });
    } else {
      item("skein-more-strip", "Essentials and pins beside the page", "", () => Services.prefs.setBoolPref("skein.ui.horizontalStrip", !Services.prefs.getBoolPref("skein.ui.horizontalStrip", false)), {
        type: "checkbox",
        checked: Services.prefs.getBoolPref("skein.ui.horizontalStrip", false),
      });
    }
    if (isPrivate && Services.prefs.getBoolPref("browser.privatebrowsing.resetPBM.enabled", false)) {
      sep();
      item("skein-more-end-private", "End private session…", "chrome://browser/skin/flame.svg", () => {
        if (Services.prompt.confirm(win, "End private session", "Close all private tabs and windows and delete their history, cookies and site data?")) {
          const { ResetPBMPanel } = ChromeUtils.importESModule("moz-src:///browser/components/privatebrowsing/ResetPBMPanel.sys.mjs");
          ResetPBMPanel._restartPBM(win);
        }
      });
    }
    if (!isPrivate && this._windows.get(win)) {
      sep();
      item("skein-more-edit-space", `Edit “${this.activeSpace(win).name}”…`, ICON_BASE + "palette.svg", () => this.openEditor(win, this.activeSpace(win).id));
      item("skein-more-new-space", "New space…", "chrome://global/skin/icons/plus.svg", () => this.promptNewSpace(win));
    }
    if (Services.prefs.getBoolPref("browser.tabs.groups.enabled", false)) {
      item("skein-more-new-folder", "New folder", ICON_BASE + "folder-plus.svg", () => ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSidebar.sys.mjs").SkeinSidebar.newFolder(win), { accel: "Ctrl+Alt+F" });
    }
    sep();
    item("skein-more-settings", "Skein settings", "chrome://global/skin/icons/settings.svg", () => win.switchToTabHavingURI("about:skein", true));
    popup.addEventListener("popuphidden", event => {
      if (event.target === popup) {
        popup.remove();
        anchor.removeAttribute("open");
      }
    });
    doc.getElementById("mainPopupSet").appendChild(popup);
    anchor.setAttribute("open", "true");
    popup.openPopup(anchor, "before_start", 0, -4);
  },

  _render(win) {
    const state = this._windows.get(win);
    if (!state) {
      return;
    }
    const doc = win.document;
    const active = this.activeSpace(win);
    doc.documentElement.setAttribute("skein-space", active.name);
    this._renderHeader(win, active);
    const list = doc.querySelector(`#${WIDGET_ID} .skein-spaces-list`);
    if (!list) {
      return;
    }
    const showLabels = Services.prefs.getBoolPref(PREF_LABELS, false);
    list.replaceChildren();
    this.spaces.forEach((space, index) => {
      const button = doc.createXULElement("toolbarbutton");
      button.className = "skein-space-button";
      button.setAttribute("role", "tab");
      button.setAttribute("label", showLabels ? space.name : [...space.name][0].toUpperCase());
      button.toggleAttribute("has-icon", !!space.icon);
      if (space.icon) {
        button.setAttribute("image", iconUrl(space.icon));
      }
      button.setAttribute("aria-label", space.name);
      const bound = space.containerId ? lazy.ContextualIdentityService.getUserContextLabel(space.containerId) : "";
      button.setAttribute("tooltiptext", `${space.name}${bound ? ` (new tabs open in the “${bound}” container)` : ""}${index < 9 ? ` — space ${index + 1}` : ""}`);
      button.style.setProperty("--skein-space-color", colorValue(space.color));
      button.toggleAttribute("selected", space.id === active.id);
      button.setAttribute("aria-selected", space.id === active.id);
      button.toggleAttribute("show-label", showLabels);
      button.addEventListener("command", () => this.switchTo(win, space.id));
      this._acceptTabDrops(win, button, space.id);
      button.addEventListener("contextmenu", event => {
        event.preventDefault();
        event.stopPropagation();
        this._openSpaceMenu(win, button, space);
      });
      list.appendChild(button);
    });
  },

  /** Tabs dragged from the tab strip and dropped on a space (or on the space
   * header, meaning the active space) move there. */
  _acceptTabDrops(win, target, spaceId) {
    const draggedTab = event => {
      const dt = event.dataTransfer;
      if (!dt || !dt.types.includes(TAB_DROP_TYPE)) {
        return null;
      }
      const tab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
      return tab && win.gBrowser.tabs.includes(tab) ? tab : null;
    };
    // Holding a dragged tab over another space switches to it and brings the
    // tab along, so it can be dropped anywhere in that space's list.
    let hoverTimer = 0;
    const cancelHover = () => {
      win.clearTimeout(hoverTimer);
      hoverTimer = 0;
    };
    target.addEventListener("dragover", event => {
      const tab = draggedTab(event);
      if (!tab) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      target.setAttribute("skein-tab-dragover", "true");
      if (spaceId && !hoverTimer && spaceId !== this.activeSpace(win).id) {
        hoverTimer = win.setTimeout(() => {
          hoverTimer = 0;
          if (target.hasAttribute("skein-tab-dragover") && !tab.closing) {
            const wasSelected = tab.selected;
            this.switchTo(win, spaceId);
            this.dropTabsOnSpace(win, tab, spaceId);
            if (wasSelected) {
              win.gBrowser.selectedTab = tab;
            }
          }
        }, HOVER_SWITCH_MS);
      }
    });
    target.addEventListener("dragleave", () => {
      target.removeAttribute("skein-tab-dragover");
      cancelHover();
    });
    target.addEventListener("drop", event => {
      target.removeAttribute("skein-tab-dragover");
      cancelHover();
      const tab = draggedTab(event);
      if (!tab) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.dropTabsOnSpace(win, tab, spaceId || this.activeSpace(win).id);
    });
  },

  dropTabsOnSpace(win, tab, spaceId) {
    const tabs = tab.multiselected ? win.gBrowser.selectedTabs : [tab];
    this.moveTabsToSpace(win, tabs, spaceId);
  },

  _renderHeader(win, active) {
    const doc = win.document;
    const container = doc.getElementById("sidebar-container");
    const sidebarMain = container?.querySelector(":scope > sidebar-main");
    if (!sidebarMain) {
      return;
    }
    let header = doc.getElementById("skein-space-header");
    if (!header) {
      header = doc.createXULElement("hbox");
      header.id = "skein-space-header";
      header.setAttribute("role", "button");
      const dot = doc.createXULElement("image");
      dot.className = "skein-space-header-dot";
      const name = doc.createXULElement("label");
      name.className = "skein-space-header-name";
      header.append(dot, name);
      const open = event => {
        event.preventDefault();
        event.stopPropagation();
        this._openSpaceMenu(win, header, this.activeSpace(win));
      };
      header.addEventListener("click", event => event.button === 0 && open(event));
      header.addEventListener("contextmenu", open);
      this._acceptTabDrops(win, header, null);
      // The header sits on the sidebar's icon and text columns by the
      // shared measurements in skein-browser.css; nothing to measure.
      win._skeinAlignHeader = () => {};
    }
    const below = container.querySelector(":scope > #skein-essentials-button") || container.querySelector(":scope > #skein-drop-zones") || sidebarMain;
    if (header.nextElementSibling !== below) {
      container.insertBefore(header, below);
    }
    header.style.setProperty("--skein-space-color", colorValue(active.color));
    header.toggleAttribute("has-icon", !!active.icon);
    const dot = header.querySelector(".skein-space-header-dot");
    if (active.icon) {
      dot.setAttribute("src", iconUrl(active.icon));
    } else {
      dot.removeAttribute("src");
    }
    this._applyTheme(win, active);
    header.querySelector(".skein-space-header-name").setAttribute("value", active.name);
    header.setAttribute("tooltiptext", `${active.name}: click for space options`);
  },

  /** Paint the window with the space's theme (skein-browser.css, "Theming"). */
  _applyTheme(win, space) {
    const root = win.document.documentElement;
    const theme = spaceTheme(space.theme);
    root.style.setProperty("--skein-space-tint", colorValue(space.color));
    if (theme.color2) {
      root.style.setProperty("--skein-space-tint-2", colorValue(theme.color2));
    } else {
      root.style.removeProperty("--skein-space-tint-2");
    }
    root.style.setProperty("--skein-theme-amount", String(theme.amount / 100));
    root.setAttribute("skein-theme", theme.style);
    root.toggleAttribute("skein-grain", theme.grain);
  },

  _openSpaceMenu(win, anchor, space) {
    const doc = win.document;
    doc.getElementById("skein-space-menu")?.remove();
    const popup = doc.createXULElement("menupopup");
    popup.id = "skein-space-menu";
    const add = (label, handler, { disabled = false, icon = "", id = "" } = {}) => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      if (id) {
        item.id = id;
      }
      if (icon) {
        item.className = "menuitem-iconic";
        item.setAttribute("image", icon);
      }
      item.disabled = disabled;
      item.addEventListener("command", handler);
      popup.appendChild(item);
      return item;
    };
    // The header is the space switcher: every space, then this one's options.
    const active = this.activeSpace(win);
    this.spaces.forEach((s, index) => {
      const item = add(s.name, () => this.switchTo(win, s.id), { icon: iconUrl(s.icon) || "" });
      item.classList.add("skein-space-menu-space", "menuitem-iconic");
      item.toggleAttribute("current", s.id === active?.id);
      item.setAttribute("aria-current", s.id === active?.id);
      item.style.setProperty("--skein-space-color", colorValue(s.color));
      if (index < 9) {
        item.setAttribute("acceltext", Services.appinfo.OS === "Darwin" ? `⌃⌥${index + 1}` : `Ctrl+Alt+${index + 1}`);
      }
    });
    popup.appendChild(doc.createXULElement("menuseparator"));
    add(`Edit “${space.name}”…`, () => this.openEditor(win, space.id), { id: "skein-space-menu-edit", icon: ICON_BASE + "palette.svg" });
    const containerMenu = doc.createXULElement("menu");
    containerMenu.id = "skein-space-menu-container";
    containerMenu.className = "menu-iconic";
    containerMenu.setAttribute("image", ICON_BASE + "layers.svg");
    const current = space.containerId || 0;
    const currentLabel = current ? lazy.ContextualIdentityService.getUserContextLabel(current) : "";
    containerMenu.setAttribute("label", `Container: ${currentLabel || "Default"}`);
    const containerPopup = doc.createXULElement("menupopup");
    containerMenu.append(containerPopup);
    const containerItem = (label, userContextId, identity) => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      item.setAttribute("type", "radio");
      item.setAttribute("checked", userContextId === current);
      if (identity) {
        item.className = "menuitem-iconic identity-color-" + identity.color + " identity-icon-" + identity.icon;
      }
      item.addEventListener("command", () => this.updateSpace(space.id, { containerId: userContextId }));
      containerPopup.append(item);
    };
    containerItem("Default (no container)", 0);
    for (const identity of lazy.ContextualIdentityService.getPublicIdentities()) {
      containerItem(lazy.ContextualIdentityService.getUserContextLabel(identity.userContextId), identity.userContextId, identity);
    }
    popup.appendChild(containerMenu);
    add("New space…", () => this.promptNewSpace(win), { icon: "chrome://global/skin/icons/plus.svg" });
    if (Services.prefs.getBoolPref("skein.ui.notes", true) && space.id === active?.id) {
      add("Notes and tasks", () => win.SkeinNotesPanel?.toggle(true), { icon: ICON_BASE + "notebook-pen.svg" });
    }
    popup.appendChild(doc.createXULElement("menuseparator"));
    add("Delete space", () => this.deleteSpace(space.id), { disabled: this.spaces.length <= 1, icon: "chrome://global/skin/icons/delete.svg" });
    add("Manage spaces…", () => win.switchToTabHavingURI("about:skein#spaces", true));
    popup.addEventListener("popuphidden", event => {
      if (event.target === popup) {
        popup.remove();
      }
    });
    doc.getElementById("mainPopupSet").appendChild(popup);
    popup.openPopup(anchor, "after_start");
  },

  /** New space: the editor, empty. */
  promptNewSpace(win) {
    this.openEditor(win, null);
  },

  openEditor(win, id) {
    const { SkeinSpaceEditor } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaceEditor.sys.mjs");
    SkeinSpaceEditor.open(win, id);
  },

  _installTabMenu(win) {
    const doc = win.document;
    const tabMenu = doc.getElementById("tabContextMenu");
    if (!tabMenu || doc.getElementById("skein-move-to-space")) {
      return;
    }
    const menu = doc.createXULElement("menu");
    menu.id = "skein-move-to-space";
    menu.setAttribute("label", "Move to Space");
    const popup = doc.createXULElement("menupopup");
    menu.appendChild(popup);
    const anchor = doc.getElementById("context_moveTabOptions") || doc.getElementById("context_reopenInContainer");
    // Essentials and pins can also be copied: the same site kept in two
    // spaces.
    const copyMenu = doc.createXULElement("menu");
    copyMenu.id = "skein-copy-to-space";
    copyMenu.setAttribute("label", "Copy to Space");
    const copyPopup = doc.createXULElement("menupopup");
    copyMenu.appendChild(copyPopup);
    if (anchor) {
      anchor.before(menu, copyMenu);
    } else {
      tabMenu.append(menu, copyMenu);
    }
    // Essentials and pins (see "essentials, pins" above).
    const mk = (id, label, handler) => {
      const item = doc.createXULElement("menuitem");
      item.id = id;
      item.setAttribute("label", label);
      item.addEventListener("command", () => handler(win.TabContextMenu?.contextTab));
      return item;
    };
    const targets = tab => (tab?.multiselected ? win.gBrowser.selectedTabs : tab ? [tab] : []);
    const addEssential = mk("skein-context-add-essential", "Add to Essentials", tab => this.setEssential(win, targets(tab), true));
    const removeEssential = mk("skein-context-remove-essential", "Remove from Essentials", tab => this.setEssential(win, targets(tab), false));
    const resetPin = mk("skein-context-reset-pin", "Reset pinned tab", tab => this.resetPinned(win, tab));
    const pinAnchor = doc.getElementById("context_unpinSelectedTabs") || doc.getElementById("context_unpinTab");
    if (pinAnchor) {
      pinAnchor.after(addEssential, removeEssential, resetPin);
    } else {
      tabMenu.append(addEssential, removeEssential, resetPin);
    }
    tabMenu.addEventListener("popupshowing", event => {
      if (event.target !== tabMenu) {
        return;
      }
      const contextTab = win.TabContextMenu?.contextTab;
      const state = this._windows.get(win);
      const essential = this.isEssential(contextTab);
      addEssential.hidden = !state || !contextTab || essential || contextTab.hasAttribute("skein-empty");
      removeEssential.hidden = !state || !essential;
      resetPin.hidden = !state || !contextTab?.pinned || essential || !this._pinnedUrl(contextTab);
      // An Essential leaves only through "Remove from Essentials": no Unpin,
      // and no Close (Unload Tab is there for freeing it).
      if (state && essential) {
        for (const id of ["context_unpinTab", "context_unpinSelectedTabs", "context_closeTab"]) {
          const node = doc.getElementById(id);
          if (node) {
            node.hidden = true;
          }
        }
      }
      menu.hidden = !state || !contextTab || this.spaces.length < 2;
      copyMenu.hidden = menu.hidden || !contextTab.pinned;
      if (menu.hidden) {
        return;
      }
      const current = this._tabSpace(win, contextTab);
      const fill = (list, copy) => {
        list.replaceChildren();
        for (const space of this.spaces) {
          const item = doc.createXULElement("menuitem");
          item.setAttribute("label", space.name);
          item.disabled = space.id === current;
          item.addEventListener("command", () => {
            const tabs = contextTab.multiselected ? win.gBrowser.selectedTabs : [contextTab];
            for (const t of tabs) {
              if (t.pinned) {
                this.copyKeptToSpace(win, t, space.id, { move: !copy });
              } else if (!copy) {
                this.moveTabsToSpace(win, [t], space.id);
              }
            }
          });
          list.appendChild(item);
        }
      };
      fill(popup, false);
      if (!copyMenu.hidden) {
        fill(copyPopup, true);
      }
    });
  },
};
