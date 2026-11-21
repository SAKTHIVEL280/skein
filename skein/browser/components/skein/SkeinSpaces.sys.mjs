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

export const SPACE_COLORS = ["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple"];
const COLOR_VALUES = {
  blue: "#37adff",
  turquoise: "#00c79a",
  green: "#51cd00",
  yellow: "#ffcb00",
  orange: "#ff9f00",
  red: "#ff613d",
  pink: "#ff4bda",
  purple: "#af51f5",
};

const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const EMPTY_URL = "chrome://browser/content/skein/empty.html";
const HOVER_SWITCH_MS = 550;
const UC = "resource://usercontext-content/";
/** Monochrome line icons a space may use instead of its colour dot. */
export const SPACE_ICONS = {
  home: { label: "Home", url: "chrome://browser/skin/home.svg" },
  work: { label: "Work", url: UC + "briefcase.svg" },
  code: { label: "Code", url: "chrome://global/skin/icons/developer.svg" },
  mail: { label: "Mail", url: "chrome://browser/skin/mail.svg" },
  reading: { label: "Reading", url: "chrome://browser/skin/reader-mode.svg" },
  research: { label: "Research", url: "chrome://global/skin/icons/search-glass.svg" },
  projects: { label: "Projects", url: "chrome://global/skin/icons/folder.svg" },
  favourites: { label: "Favourites", url: "chrome://global/skin/icons/heart.svg" },
  shopping: { label: "Shopping", url: UC + "cart.svg" },
  finance: { label: "Finance", url: UC + "dollar.svg" },
  travel: { label: "Travel", url: UC + "vacation.svg" },
  leisure: { label: "Leisure", url: UC + "chill.svg" },
  food: { label: "Food", url: UC + "food.svg" },
  nature: { label: "Nature", url: UC + "tree.svg" },
  private: { label: "Private", url: UC + "fingerprint.svg" },
  gifts: { label: "Gifts", url: UC + "gift.svg" },
};

/** A known icon id, or "" (the colour dot). Anything else is dropped. */
export function spaceIcon(value) {
  return typeof value === "string" && Object.hasOwn(SPACE_ICONS, value) ? value : "";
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
              color: SPACE_COLORS.includes(s.color) ? s.color : "blue",
              containerId: Number.isInteger(s.containerId) && s.containerId > 0 ? s.containerId : 0,
              icon: spaceIcon(s.icon),
            }))
        : [];
      if (!list.length) {
        list = [{ id: "home", name: "Home", color: "blue", containerId: 0, icon: "" }];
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

  createSpace(name, { color, containerId = 0, icon = "" } = {}) {
    name = String(name).trim().slice(0, 64);
    if (!name) {
      return null;
    }
    const space = {
      id: newId(),
      name,
      color: SPACE_COLORS.includes(color) ? color : SPACE_COLORS[this.spaces.length % SPACE_COLORS.length],
      containerId: Number.isInteger(containerId) && containerId > 0 ? containerId : 0,
      icon: spaceIcon(icon),
    };
    this.spaces.push(space);
    this._save();
    return space;
  },

  updateSpace(id, { name, color, containerId, icon }) {
    const space = this.getSpace(id);
    if (!space) {
      return;
    }
    if (typeof name === "string" && name.trim()) {
      space.name = name.trim().slice(0, 64);
    }
    if (SPACE_COLORS.includes(color)) {
      space.color = color;
    }
    if (Number.isInteger(containerId) && containerId >= 0) {
      space.containerId = containerId;
    }
    if (typeof icon === "string") {
      space.icon = spaceIcon(icon);
    }
    this._save();
  },

  /** Delete a space; its tabs move to the first remaining space. */
  deleteSpace(id) {
    if (this.spaces.length <= 1 || !this.getSpace(id)) {
      return false;
    }
    this._spaces = this.spaces.filter(s => s.id !== id);
    const fallback = this._spaces[0].id;
    for (const win of lazy.BrowserWindowTracker.orderedWindows) {
      const state = this._windows.get(win);
      if (!state) {
        continue;
      }
      for (const tab of win.gBrowser.tabs) {
        if (this._tabSpace(win, tab) === id) {
          this._setTabSpace(tab, fallback);
        }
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
      const inSpace = gBrowser.tabs.filter(t => !t.closing && this._tabSpace(win, t) === id);
      let target = state.lastTab.get(id);
      if (!target || !inSpace.includes(target)) {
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

  promptNewSpace(win) {
    const input = { value: "" };
    const ok = Services.prompt.prompt(win, "New space", "Name for the new space:", input, null, {});
    if (!ok) {
      return;
    }
    const space = this.createSpace(input.value);
    if (space) {
      this.switchTo(win, space.id);
    }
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
        const home = doc.createXULElement("toolbarbutton");
        home.className = "skein-home-button toolbarbutton-1";
        home.setAttribute("label", "Home");
        home.setAttribute("tooltiptext", "Home: notes, tasks and widgets for this space");
        home.addEventListener("command", () => {
          const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
          SkeinFocus.goHome(doc.defaultView);
        });
        const notes = doc.createXULElement("toolbarbutton");
        notes.className = "skein-notes-button toolbarbutton-1";
        notes.setAttribute("label", "Notes and tasks");
        notes.setAttribute("tooltiptext", "Notes, tasks and focus (Ctrl+Alt+N)");
        notes.addEventListener("command", () => doc.defaultView.SkeinNotesPanel?.toggle());
        const keys = doc.createXULElement("toolbarbutton");
        keys.className = "skein-shortcuts-button toolbarbutton-1";
        keys.setAttribute("label", "Keyboard shortcuts");
        keys.setAttribute("tooltiptext", "Keyboard shortcuts (Ctrl+Alt+K)");
        keys.addEventListener("command", () => doc.defaultView.SkeinShortcuts?.toggle());
        const tools = doc.createXULElement("hbox");
        tools.className = "skein-footer-tools";
        tools.append(home, notes, keys);
        item.appendChild(tools);
        item.appendChild(list);
        const add = doc.createXULElement("toolbarbutton");
        add.className = "skein-space-add toolbarbutton-1";
        add.setAttribute("label", "+");
        add.setAttribute("tooltiptext", "New space");
        add.addEventListener("command", () => this.promptNewSpace(doc.defaultView));
        item.appendChild(add);
        doc.defaultView.setTimeout(() => this._render(doc.defaultView), 0);
        return item;
      },
    });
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
        button.setAttribute("image", SPACE_ICONS[space.icon].url);
      }
      button.setAttribute("aria-label", space.name);
      const bound = space.containerId ? lazy.ContextualIdentityService.getUserContextLabel(space.containerId) : "";
      button.setAttribute("tooltiptext", `${space.name}${bound ? ` (new tabs open in the “${bound}” container)` : ""}${index < 9 ? ` — space ${index + 1}` : ""}`);
      button.style.setProperty("--skein-space-color", COLOR_VALUES[space.color]);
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
    // tab along, so it can be dropped anywhere in that space's list (Zen).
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
      // Keep the header's icon and name on the tab rows' icon and label
      // columns, whatever the density or a skill does to tab padding.
      const align = () =>
        win.requestAnimationFrame(() => {
          const tab = win.gBrowser.visibleTabs.find(t => !t.pinned && t.querySelector(".tab-icon-stack")?.getBoundingClientRect().width > 0);
          const hr = header.getBoundingClientRect();
          if (!tab || !(hr.width > 0)) {
            return;
          }
          const icon = tab.querySelector(".tab-icon-stack").getBoundingClientRect();
          const label = tab.querySelector(".tab-label-container")?.getBoundingClientRect();
          const rtl = win.getComputedStyle(header).direction === "rtl";
          const iconCenter = rtl ? hr.right - (icon.left + icon.width / 2) : icon.left + icon.width / 2 - hr.left;
          const pad = Math.max(0, Math.round(iconCenter - 4));
          header.style.setProperty("--skein-header-pad", `${pad}px`);
          if (label?.width > 0) {
            const labelStart = rtl ? hr.right - label.right : label.left - hr.left;
            header.style.setProperty("--skein-header-name-gap", `${Math.round(labelStart - pad - 16)}px`);
          }
        });
      win.gBrowser.tabContainer.addEventListener("TabSelect", align);
      win.gBrowser.tabContainer.addEventListener("TabOpen", align);
      win.addEventListener("resize", align);
      const observer = { observe: align };
      Services.prefs.addObserver("browser.uidensity", observer);
      Services.obs.addObserver(observer, "skein-customization-changed");
      win.addEventListener(
        "unload",
        () => {
          Services.prefs.removeObserver("browser.uidensity", observer);
          Services.obs.removeObserver(observer, "skein-customization-changed");
        },
        { once: true }
      );
      win.addEventListener("SkeinSpaceChanged", align);
      win._skeinAlignHeader = align;
    }
    win._skeinAlignHeader?.();
    if (header.nextElementSibling !== sidebarMain) {
      container.insertBefore(header, sidebarMain);
    }
    header.style.setProperty("--skein-space-color", COLOR_VALUES[active.color]);
    header.toggleAttribute("has-icon", !!active.icon);
    const dot = header.querySelector(".skein-space-header-dot");
    if (active.icon) {
      dot.setAttribute("src", SPACE_ICONS[active.icon].url);
    } else {
      dot.removeAttribute("src");
    }
    doc.documentElement.style.setProperty("--skein-space-tint", COLOR_VALUES[active.color]);
    header.querySelector(".skein-space-header-name").setAttribute("value", active.name);
    header.setAttribute("tooltiptext", `${active.name}: click for space options`);
  },

  _openSpaceMenu(win, anchor, space) {
    const doc = win.document;
    doc.getElementById("skein-space-menu")?.remove();
    const popup = doc.createXULElement("menupopup");
    popup.id = "skein-space-menu";
    const add = (label, handler, disabled = false) => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      item.disabled = disabled;
      item.addEventListener("command", handler);
      popup.appendChild(item);
    };
    add("Rename…", () => {
      const input = { value: space.name };
      if (Services.prompt.prompt(win, "Rename space", "Name:", input, null, {})) {
        this.updateSpace(space.id, { name: input.value });
      }
    });
    const colors = doc.createXULElement("menu");
    colors.setAttribute("label", "Color");
    const colorPopup = doc.createXULElement("menupopup");
    for (const color of SPACE_COLORS) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", color[0].toUpperCase() + color.slice(1));
      item.setAttribute("type", "radio");
      item.toggleAttribute("checked", space.color === color);
      item.addEventListener("command", () => this.updateSpace(space.id, { color }));
      colorPopup.appendChild(item);
    }
    colors.appendChild(colorPopup);
    popup.appendChild(colors);

    const icons = doc.createXULElement("menu");
    icons.setAttribute("label", "Icon");
    const iconPopup = doc.createXULElement("menupopup");
    iconPopup.className = "skein-space-icon-menu";
    const addIcon = (label, icon) => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      item.setAttribute("type", "radio");
      item.toggleAttribute("checked", space.icon === icon);
      item.addEventListener("command", () => this.updateSpace(space.id, { icon }));
      iconPopup.appendChild(item);
      return item;
    };
    addIcon("Colour dot", "");
    iconPopup.appendChild(doc.createXULElement("menuseparator"));
    for (const [id, { label, url }] of Object.entries(SPACE_ICONS)) {
      const item = addIcon(label, id);
      item.classList.add("menuitem-iconic");
      item.setAttribute("image", url);
    }
    icons.appendChild(iconPopup);
    popup.appendChild(icons);

    const containers = doc.createXULElement("menu");
    containers.setAttribute("label", "Open new tabs in container");
    const containerPopup = doc.createXULElement("menupopup");
    const addContainer = (label, id) => {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", label);
      item.setAttribute("type", "radio");
      item.toggleAttribute("checked", space.containerId === id);
      item.addEventListener("command", () => this.updateSpace(space.id, { containerId: id }));
      containerPopup.appendChild(item);
    };
    addContainer("No container", 0);
    for (const identity of lazy.ContextualIdentityService.getPublicIdentities()) {
      addContainer(lazy.ContextualIdentityService.getUserContextLabel(identity.userContextId), identity.userContextId);
    }
    containers.appendChild(containerPopup);
    popup.appendChild(containers);

    popup.appendChild(doc.createXULElement("menuseparator"));
    add("Delete space", () => this.deleteSpace(space.id), this.spaces.length <= 1);
    if (Services.prefs.getBoolPref("skein.ui.notes", true) && space.id === this.activeSpace(win)?.id) {
      add("Notes and tasks", () => win.SkeinNotesPanel?.toggle(true));
    }
    add("Manage spaces…", () => win.switchToTabHavingURI("about:skein#spaces", true));
    popup.addEventListener("popuphidden", event => {
      if (event.target === popup) {
        popup.remove();
      }
    });
    doc.getElementById("mainPopupSet").appendChild(popup);
    popup.openPopup(anchor, "after_start");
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
    if (anchor) {
      anchor.before(menu);
    } else {
      tabMenu.appendChild(menu);
    }
    tabMenu.addEventListener("popupshowing", event => {
      if (event.target !== tabMenu) {
        return;
      }
      const contextTab = win.TabContextMenu?.contextTab;
      const state = this._windows.get(win);
      menu.hidden = !state || !contextTab || this.spaces.length < 2;
      if (menu.hidden) {
        return;
      }
      popup.replaceChildren();
      const current = this._tabSpace(win, contextTab);
      for (const space of this.spaces) {
        const item = doc.createXULElement("menuitem");
        item.setAttribute("label", space.name);
        item.disabled = space.id === current;
        item.addEventListener("command", () => {
          const tabs = contextTab.multiselected ? win.gBrowser.selectedTabs : [contextTab];
          this.moveTabsToSpace(win, tabs, space.id);
        });
        popup.appendChild(item);
      }
    });
  },
};
