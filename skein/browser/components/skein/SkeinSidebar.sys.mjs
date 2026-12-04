/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Sidebar pieces that only exist in some modes:
 *  - the Essentials button (a 3x3 grid icon) that stands in for the
 *    Essentials tiles where there is no room for them: the compact sidebar
 *    and the horizontal layout's strip. It opens a panel of every Essential.
 *  - the strip: with horizontal tabs, a narrow column at the side of the page
 *    with the Essentials button and this space's pins, toggled from the
 *    toolbar's sidebar button (skein.ui.horizontalStrip).
 *  - the resize grip on a sidebar that shows on hover, which has no splitter
 *    of its own because it floats over the page.
 *
 * Skein's own implementation; Essentials and pins are ordinary pinned tabs
 * (SkeinSpaces), so everything here only reflects and selects them.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SkeinSpaces: "moz-src:///browser/components/skein/SkeinSpaces.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
});

const NS = "http://www.w3.org/1999/xhtml";
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";
const PREF_STRIP = "skein.ui.horizontalStrip";
const FOLDER_KEY = "skein-folder-parents";
const MAX_FOLDER_DEPTH = 4;
const MIN_W = 180;
const MAX_W = 520;

function tabIcon(tab) {
  return tab.getAttribute("image") || "chrome://global/skin/icons/defaultFavicon.svg";
}

export const SkeinSidebar = {
  browserWindowDelayedStartup(win) {
    if (!win.gBrowser || !win.toolbar.visible) {
      return;
    }
    this._initEssentialsButton(win);
    this._initEssentialsFrame(win);
    this._initDropZones(win);
    this._initStrip(win);
    this._initResizer(win);
    this._initFolders(win);
  },

  /**
   * Folders are Firefox tab groups (bug report 2, 4.5). New folder puts the
   * current tab (or the selected tabs, or a new tab) in one and asks for its
   * name and colour; double-clicking a folder's name renames it.
   */
  newFolder(win) {
    const gBrowser = win.gBrowser;
    const usable = t => t && !t.pinned && !t.group && !t.closing && !t.hasAttribute("skein-empty") && !t.hasAttribute("skein-glance");
    let tabs = gBrowser.selectedTabs.filter(usable);
    if (!tabs.length) {
      tabs = [gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL)];
      gBrowser.selectedTab = tabs[0];
    }
    return gBrowser.addTabGroup(tabs, { insertBefore: tabs[0], isUserTriggered: true });
  },

  /* ----------------------------------------------------- nested folders */

  /*
   * Firefox's tab groups cannot contain groups, so nesting is Skein's own
   * layer on top: each folder may name a parent folder (saved with the
   * window's session), a subfolder is kept right after its parent's tabs and
   * indented one step per level, and collapsing a folder hides its
   * subfolders. Moving a folder with the mouse places it by where it lands:
   * among a folder's subfolders it becomes one, among top-level tabs it
   * leaves its parent.
   */

  _folderState(win) {
    if (!win._skeinFolders) {
      let parents = {};
      try {
        parents = JSON.parse(lazy.SessionStore.getCustomWindowValue(win, FOLDER_KEY) || "{}") || {};
      } catch (e) {}
      win._skeinFolders = { parents, busy: false, queued: false };
    }
    return win._skeinFolders;
  },

  _saveFolders(win) {
    const { parents } = this._folderState(win);
    try {
      lazy.SessionStore.setCustomWindowValue(win, FOLDER_KEY, JSON.stringify(parents));
    } catch (e) {}
  },

  /** The folder a folder sits in, or null. */
  folderParent(win, group) {
    const id = this._folderState(win).parents[group?.id];
    const parent = id ? win.gBrowser.getTabGroupById(id) : null;
    return parent && parent !== group && parent.isConnected ? parent : null;
  },

  _folderAncestors(win, group) {
    const out = [];
    for (let p = this.folderParent(win, group); p && !out.includes(p); p = this.folderParent(win, p)) {
      out.push(p);
    }
    return out;
  },

  _folderChildren(win, group) {
    return (win.gBrowser.tabGroups || []).filter(g => this.folderParent(win, g) === group);
  },

  _folderHeight(win, group) {
    const kids = this._folderChildren(win, group);
    return 1 + (kids.length ? Math.max(...kids.map(k => this._folderHeight(win, k))) : 0);
  },

  /** Whether `group` may be put inside `parent` (null: top level). */
  canNestFolder(win, group, parent) {
    if (!parent) {
      return true;
    }
    if (parent === group || this._folderAncestors(win, parent).includes(group)) {
      return false;
    }
    return this._folderAncestors(win, parent).length + 1 + this._folderHeight(win, group) <= MAX_FOLDER_DEPTH;
  },

  setFolderParent(win, group, parent) {
    if (!group?.id || !this.canNestFolder(win, group, parent)) {
      return false;
    }
    const { parents } = this._folderState(win);
    if (parent) {
      parents[group.id] = parent.id;
      if (parent.collapsed) {
        parent.collapsed = false;
      }
    } else {
      delete parents[group.id];
    }
    this._saveFolders(win);
    this._layoutFolders(win);
    return true;
  },

  /** A new folder inside `parent`, with a new tab, asking for its name. */
  newSubfolder(win, parent) {
    if (!parent || !this.canNestFolder(win, { id: "" }, parent)) {
      return null;
    }
    const gBrowser = win.gBrowser;
    const tab = gBrowser.addTrustedTab(win.BROWSER_NEW_TAB_URL, { userContextId: lazy.SkeinSpaces.containerForNewTab?.(win) || 0 });
    gBrowser.selectedTab = tab;
    const group = gBrowser.addTabGroup([tab], { insertBefore: tab, isUserTriggered: true });
    this._folderState(win).parents[group.id] = parent.id;
    parent.collapsed = false;
    this._saveFolders(win);
    this._layoutFolders(win);
    return group;
  },

  _folderItems(win) {
    return [...win.gBrowser.tabContainer.arrowScrollbox.children].filter(e => e.localName === "tab-group" || (win.gBrowser.isTab(e) && !e.pinned));
  },

  /** Keep each subfolder right after its parent; set depth and visibility. */
  _layoutFolders(win) {
    const st = this._folderState(win);
    if (st.busy) {
      return;
    }
    st.busy = true;
    const gBrowser = win.gBrowser;
    try {
      const groups = gBrowser.tabGroups || [];
      const place = parent => {
        let anchor = parent;
        const kids = this._folderItems(win).filter(e => e.localName === "tab-group" && this.folderParent(win, e) === parent);
        for (const kid of kids) {
          if (anchor.nextElementSibling !== kid) {
            gBrowser.moveTabAfter(kid, anchor);
          }
          anchor = place(kid);
        }
        return anchor;
      };
      for (const g of groups.filter(g => !this.folderParent(win, g))) {
        place(g);
      }
      const selected = gBrowser.selectedTab;
      for (const g of gBrowser.tabGroups || []) {
        const ancestors = this._folderAncestors(win, g);
        if (ancestors.length) {
          g.setAttribute("skein-folder-depth", ancestors.length);
          g.style.setProperty("--skein-folder-depth", ancestors.length);
        } else {
          g.removeAttribute("skein-folder-depth");
          g.style.removeProperty("--skein-folder-depth");
        }
        const hidden = ancestors.some(a => a.collapsed) && !g.tabs.includes(selected);
        g.toggleAttribute("skein-folder-hidden", hidden);
        g.toggleAttribute("skein-folder-parent", this._folderChildren(win, g).length > 0);
      }
    } finally {
      st.busy = false;
    }
  },

  _queueFolderLayout(win) {
    const st = this._folderState(win);
    if (st.queued) {
      return;
    }
    st.queued = true;
    win.setTimeout(() => {
      st.queued = false;
      this._layoutFolders(win);
    }, 0);
  },

  /** A folder moved by the user: its parent follows where it landed. */
  _folderLanded(win, group) {
    const st = this._folderState(win);
    if (st.busy || !group.isConnected) {
      return;
    }
    const mine = new Set([group]);
    const collect = g => this._folderChildren(win, g).forEach(k => (mine.add(k), collect(k)));
    collect(group);
    const items = this._folderItems(win).filter(e => e === group || !mine.has(e));
    const i = items.indexOf(group);
    const prev = items[i - 1];
    const next = items[i + 1];
    const old = this.folderParent(win, group);
    let parent = null;
    if (next?.localName === "tab-group" && this.folderParent(win, next)) {
      parent = this.folderParent(win, next);
    } else if (prev?.localName === "tab-group") {
      // Right after a folder's block: that folder's level, or any level above
      // it. A drag picks the deepest level whose indent the pointer reached
      // (as in Zen); a move without a drag keeps the folder where it was.
      const levels = [prev, ...this._folderAncestors(win, prev)].slice(1);
      const drag = win._skeinFolderDrag;
      if (drag && Date.now() - drag.t < 1500) {
        const left = g => g.querySelector(".tab-group-label-container")?.getBoundingClientRect().left ?? 0;
        const rtl = win.document.dir === "rtl";
        parent = levels.find(a => (rtl ? left(a) - drag.x : drag.x - left(a)) >= 14) || null;
      } else if (old && levels.includes(old)) {
        parent = old;
      }
    }
    if (parent !== old && !this.setFolderParent(win, group, parent)) {
      this._layoutFolders(win);
    }
  },

  /** Folder actions in Firefox's folder panel (right-click a folder). */
  _initFolderMenu(win) {
    const doc = win.document;
    const menu = win.gBrowser.tabGroupMenu;
    const panel = menu?.panel;
    const actions = panel?.querySelector(".tab-group-edit-actions");
    if (!actions || doc.getElementById("skeinFolder_newSubfolder")) {
      return;
    }
    const button = (id, label, fn) => {
      const b = doc.createXULElement("toolbarbutton");
      b.id = id;
      b.className = "subviewbutton";
      b.setAttribute("tabindex", "0");
      b.setAttribute("label", label);
      b.addEventListener("command", fn);
      return b;
    };
    const popup = doc.createXULElement("menupopup");
    popup.id = "skein-folder-move-menu";
    doc.getElementById("mainPopupSet").append(popup);
    const sub = button("skeinFolder_newSubfolder", "New subfolder", () => {
      const parent = menu.activeGroup;
      menu.close();
      this.newSubfolder(win, parent);
    });
    const into = button("skeinFolder_moveInto", "Move into folder", () => {
      const group = menu.activeGroup;
      popup.replaceChildren();
      for (const g of win.gBrowser.tabGroups) {
        if (g === group || g.hasAttribute("skein-space-hidden") || !this.canNestFolder(win, group, g) || this.folderParent(win, group) === g) {
          continue;
        }
        const item = doc.createXULElement("menuitem");
        item.setAttribute("label", "\u2003".repeat(this._folderAncestors(win, g).length) + (g.label || "Unnamed folder"));
        item.addEventListener("command", () => {
          menu.close();
          this.setFolderParent(win, group, g);
        });
        popup.append(item);
      }
      popup.openPopup(into, "after_start");
    });
    const out = button("skeinFolder_moveOut", "Move out of folder", () => {
      const group = menu.activeGroup;
      menu.close();
      this.setFolderParent(win, group, this.folderParent(win, this.folderParent(win, group)));
    });
    actions.querySelector("#tabGroupEditor_addNewTabInGroup")?.after(sub, into, out);
    panel.addEventListener("popupshowing", e => {
      if (e.target !== panel) {
        return;
      }
      const group = menu.activeGroup;
      if (!group) {
        return;
      }
      sub.disabled = !this.canNestFolder(win, { id: "" }, group);
      into.disabled = !win.gBrowser.tabGroups.some(g => g !== group && !g.hasAttribute("skein-space-hidden") && this.canNestFolder(win, group, g) && this.folderParent(win, group) !== g);
      out.hidden = !this.folderParent(win, group);
    });
  },

  _initFolders(win) {
    const relayout = () => this._queueFolderLayout(win);
    for (const type of ["TabGroupCreate", "TabGroupRemoved", "TabGroupCollapse", "TabGroupExpand", "TabGrouped", "TabUngrouped", "TabSelect", "TabMove", "TabOpen", "SSWindowRestored", "SkeinSpaceChanged"]) {
      win.addEventListener(type, relayout);
    }
    win.addEventListener("SSWindowRestored", () => {
      win._skeinFolders = null;
      relayout();
    });
    win.addEventListener("TabGroupRemoved", e => {
      // Its subfolders move up a level.
      const gone = e.target;
      const st = this._folderState(win);
      const up = st.parents[gone.id];
      let changed = false;
      for (const [id, pid] of Object.entries(st.parents)) {
        if (pid === gone.id) {
          if (up) {
            st.parents[id] = up;
          } else {
            delete st.parents[id];
          }
          changed = true;
        }
      }
      delete st.parents[gone.id];
      if (changed) {
        this._saveFolders(win);
      }
    });
    // Synchronous: the move is done, and the layout queued by its TabMove
    // events must not reshuffle before the landing place is read.
    win.addEventListener("TabGroupMoved", e => this._folderLanded(win, e.target));
    win.gBrowser.tabContainer.addEventListener(
      "dragover",
      e => {
        const dragged = e.dataTransfer?.mozGetDataAt(TAB_DROP_TYPE, 0);
        if (dragged?.classList?.contains("tab-group-label")) {
          win._skeinFolderDrag = { x: e.clientX, t: Date.now() };
        }
      },
      true
    );
    win.setTimeout(() => {
      try {
        this._initFolderMenu(win);
      } catch (e) {
        console.error("Skein: folder menu", e);
      }
      this._layoutFolders(win);
    }, 0);
    win.gBrowser.tabContainer.addEventListener(
      "dblclick",
      e => {
        const label = e.target.closest?.(".tab-group-label");
        const group = label?.closest("tab-group");
        if (group && e.button === 0) {
          e.stopPropagation();
          e.preventDefault();
          win.gBrowser.tabGroupMenu.openEditModal(group);
        }
      },
      true
    );
  },

  /** Essentials of the window's active space, in order. */
  _essentials(win) {
    return win.gBrowser.tabs.filter(t => lazy.SkeinSpaces.isEssential(t) && !t.closing && !t.hasAttribute("skein-space-hidden"));
  },

  _pins(win) {
    return win.gBrowser.tabs.filter(t => t.pinned && !lazy.SkeinSpaces.isEssential(t) && !t.closing && !t.hasAttribute("skein-space-hidden"));
  },

  _button(doc, cls, label) {
    const b = doc.createElementNS(NS, "button");
    b.className = cls;
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  },

  /* ------------------------------------------------------- essentials menu */

  _initEssentialsButton(win) {
    const doc = win.document;
    const container = doc.getElementById("sidebar-container");
    if (!container || doc.getElementById("skein-essentials-button")) {
      return;
    }
    const button = this._button(doc, "skein-essentials-button", "Essentials");
    button.id = "skein-essentials-button";
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => this.openEssentials(win, button));
    const place = () => {
      const below = container.querySelector(":scope > #skein-drop-zones") || container.querySelector(":scope > sidebar-main");
      if (below && button.nextElementSibling !== below) {
        below.before(button);
      }
    };
    place();
    const sync = () => {
      place();
      const n = this._essentials(win).length;
      button.hidden = !n;
      button.dataset.count = String(n);
      button.title = n ? `Essentials (${n})` : "Essentials";
    };
    this._onTabsChanged(win, sync);
    win.setTimeout(sync, 0);
  },

  /** A panel with every Essential of the active space as a tile. */
  openEssentials(win, anchor) {
    const doc = win.document;
    let panel = doc.getElementById("skein-essentials-panel");
    if (!panel) {
      panel = doc.createXULElement("panel");
      panel.id = "skein-essentials-panel";
      panel.setAttribute("type", "arrow");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", "Essentials");
      panel.setAttribute("noautofocus", "true");
      const grid = doc.createElementNS(NS, "div");
      grid.className = "skein-ess-grid";
      grid.setAttribute("role", "listbox");
      panel.append(grid);
      panel.addEventListener("popuphidden", () => anchor.removeAttribute("open"));
      doc.getElementById("mainPopupSet").append(panel);
    }
    const grid = panel.querySelector(".skein-ess-grid");
    const tiles = this._essentials(win).map(tab => {
      const tile = this._button(doc, "skein-ess-tile", tab.label);
      tile.setAttribute("role", "option");
      tile.toggleAttribute("selected", tab.selected);
      tile.toggleAttribute("pending", tab.hasAttribute("pending") || tab.hasAttribute("discarded"));
      tile.setAttribute("aria-selected", tab.selected);
      const icon = doc.createElementNS(NS, "img");
      icon.className = "skein-ess-icon";
      icon.alt = "";
      icon.src = tabIcon(tab);
      const label = doc.createElementNS(NS, "span");
      label.className = "skein-ess-label";
      label.textContent = tab.label;
      tile.append(icon, label);
      tile.addEventListener("click", () => {
        win.gBrowser.selectedTab = tab;
        panel.hidePopup();
      });
      tile.addEventListener("auxclick", e => {
        if (e.button === 1) {
          win.gBrowser.removeTab(tab, { isUserTriggered: true, triggeringEvent: e });
          panel.hidePopup();
        }
      });
      return tile;
    });
    if (!tiles.length) {
      const empty = doc.createElementNS(NS, "p");
      empty.className = "skein-ess-empty";
      empty.textContent = "No Essentials in this space. Right-click a tab and choose Add to Essentials.";
      tiles.push(empty);
    }
    grid.replaceChildren(...tiles);
    anchor.setAttribute("open", "true");
    const rtl = win.getComputedStyle(anchor).direction === "rtl";
    const end = doc.documentElement.hasAttribute("skein-sidebar-end");
    panel.openPopup(anchor, end !== rtl ? "start_before" : "end_before", 0, 0);
  },

  /* ------------------------------------------------------ essentials frame */

  /** The Essentials are a framed section of their own. They share Firefox's
   * pinned grid with the pins, so the frame's height is measured: from the
   * grid's top to the bottom of the last Essential tile. */
  _initEssentialsFrame(win) {
    const doc = win.document;
    const pinned = doc.getElementById("pinned-tabs-container");
    if (!pinned) {
      return;
    }
    let queued = false;
    const measure = () => {
      queued = false;
      const tiles = this._essentials(win);
      const last = tiles.at(-1);
      const wrapper = pinned.shadowRoot?.querySelector("[part~='items-wrapper']");
      if (!last || !wrapper || !doc.documentElement.hasAttribute("skein-sidebar-toolbar")) {
        pinned.style.removeProperty("--skein-ess-frame-h");
        return;
      }
      const top = wrapper.getBoundingClientRect().top;
      const bottom = Math.max(...tiles.map(t => t.getBoundingClientRect().bottom));
      const h = Math.round(bottom - top);
      if (h > 0) {
        pinned.style.setProperty("--skein-ess-frame-h", `${h}px`);
      }
    };
    const queue = () => {
      if (!queued) {
        queued = true;
        win.requestAnimationFrame(measure);
      }
    };
    this._onTabsChanged(win, queue);
    new win.ResizeObserver(queue).observe(pinned);
    win.setTimeout(queue, 0);
  },

  /* ------------------------------------------------------------ drop zones */

  /** While a tab is dragged, two targets under the space header say where it
   * can be kept: Essentials or Pins. */
  _initDropZones(win) {
    const doc = win.document;
    const root = doc.documentElement;
    const container = doc.getElementById("sidebar-container");
    if (!container || doc.getElementById("skein-drop-zones")) {
      return;
    }
    const zones = doc.createElementNS(NS, "div");
    zones.id = "skein-drop-zones";
    const make = (zone, label) => {
      const z = doc.createElementNS(NS, "div");
      z.className = "skein-drop-zone";
      z.dataset.zone = zone;
      z.textContent = label;
      return z;
    };
    zones.append(make("essentials", "Add to Essentials"), make("pins", "Pin to this space"));
    const place = () => {
      const main = container.querySelector(":scope > sidebar-main");
      if (main && zones.nextElementSibling !== main) {
        main.before(zones);
      }
    };
    place();
    const dragged = e => {
      const dt = e.dataTransfer;
      if (!dt?.types.includes(TAB_DROP_TYPE)) {
        return null;
      }
      const tab = dt.mozGetDataAt(TAB_DROP_TYPE, 0);
      return tab && win.gBrowser.tabs.includes(tab) ? tab : null;
    };
    const tabs = win.gBrowser.tabContainer;
    const end = () => {
      root.removeAttribute("skein-dragging-tab");
      tabs.style.removeProperty("--skein-drag-w");
      for (const z of zones.children) {
        z.removeAttribute("over");
      }
    };
    tabs.addEventListener(
      "dragstart",
      e => {
        const tab = e.target.closest?.(".tabbrowser-tab");
        if (!tab || !root.hasAttribute("skein-sidebar-toolbar")) {
          return;
        }
        place();
        // An Essential keeps its tile width while it moves.
        if (lazy.SkeinSpaces.isEssential(tab)) {
          tabs.style.setProperty("--skein-drag-w", `${Math.round(tab.getBoundingClientRect().width)}px`);
        }
        win.setTimeout(() => {
          root.setAttribute("skein-dragging-tab", lazy.SkeinSpaces.isEssential(tab) ? "essential" : tab.pinned ? "pin" : "tab");
        }, 0);
      },
      true
    );
    tabs.addEventListener("dragend", end, true);
    win.addEventListener("drop", () => win.setTimeout(end, 0), true);
    for (const z of zones.children) {
      z.addEventListener("dragover", e => {
        if (!dragged(e)) {
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        z.setAttribute("over", "");
      });
      z.addEventListener("dragleave", () => z.removeAttribute("over"));
      z.addEventListener("drop", e => {
        const tab = dragged(e);
        end();
        if (!tab) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (z.dataset.zone === "essentials") {
          lazy.SkeinSpaces.setEssential(win, [tab], true);
        } else {
          lazy.SkeinSpaces.makePin(win, tab);
        }
      });
    }
  },

  /* ----------------------------------------------------------------- strip */

  _initStrip(win) {
    const doc = win.document;
    const tabbox = doc.getElementById("tabbrowser-tabbox");
    if (!tabbox || doc.getElementById("skein-strip")) {
      return;
    }
    const strip = doc.createElementNS(NS, "nav");
    strip.id = "skein-strip";
    strip.setAttribute("aria-label", "Essentials and pins");
    const ess = this._button(doc, "skein-essentials-button", "Essentials");
    ess.setAttribute("aria-haspopup", "dialog");
    ess.addEventListener("click", () => this.openEssentials(win, ess));
    const pins = doc.createElementNS(NS, "div");
    pins.className = "skein-strip-pins";
    strip.append(ess, pins);
    tabbox.before(strip);
    let queued = false;
    const render = () => {
      queued = false;
      const essentials = this._essentials(win);
      ess.hidden = !essentials.length;
      ess.title = `Essentials (${essentials.length})`;
      pins.replaceChildren(
        ...this._pins(win).map(tab => {
          const b = this._button(doc, "skein-strip-pin", tab.label);
          b.toggleAttribute("selected", tab.selected);
          b.toggleAttribute("pending", tab.hasAttribute("pending") || tab.hasAttribute("discarded"));
          b.style.backgroundImage = `url("${tabIcon(tab).replace(/"/g, "%22")}")`;
          b.addEventListener("click", () => (win.gBrowser.selectedTab = tab));
          b.addEventListener("auxclick", e => e.button === 1 && win.gBrowser.removeTab(tab, { isUserTriggered: true, triggeringEvent: e }));
          b.addEventListener("contextmenu", e => {
            e.preventDefault();
            win.TabContextMenu.contextTab = tab;
            doc.getElementById("tabContextMenu").openPopupAtScreen(e.screenX, e.screenY, true, e);
          });
          return b;
        })
      );
      strip.toggleAttribute("empty", !essentials.length && !pins.children.length);
    };
    const queue = () => {
      if (!queued && doc.documentElement.hasAttribute("skein-strip-open")) {
        queued = true;
        win.requestAnimationFrame(render);
      }
    };
    this._onTabsChanged(win, queue);
    const onPref = () => win.setTimeout(queue, 0);
    Services.prefs.addObserver(PREF_STRIP, onPref);
    win.addEventListener("unload", () => Services.prefs.removeObserver(PREF_STRIP, onPref), { once: true });
    queue();
  },

  toggleStrip() {
    Services.prefs.setBoolPref(PREF_STRIP, !Services.prefs.getBoolPref(PREF_STRIP, false));
  },

  _onTabsChanged(win, fn) {
    const c = win.gBrowser.tabContainer;
    for (const type of ["TabPinned", "TabUnpinned", "TabSelect", "TabMove", "TabClose", "TabOpen", "SSTabRestored"]) {
      c.addEventListener(type, () => win.setTimeout(fn, 0));
    }
    c.addEventListener("TabAttrModified", e => {
      const changed = e.detail?.changed || [];
      if (e.target.pinned && changed.some(a => ["image", "label", "pending", "discarded", "skein-essential", "skein-space-hidden"].includes(a))) {
        fn();
      }
    });
    win.addEventListener("SkeinSpaceChanged", () => win.setTimeout(fn, 0));
    win.addEventListener("SkeinPinsChanged", () => win.setTimeout(fn, 0));
  },

  /* --------------------------------------------------------------- resizer */

  /** A sidebar that shows on hover floats over the page, so Firefox's
   * splitter is not next to it: give it a grip on its own edge. */
  _initResizer(win) {
    const doc = win.document;
    const root = doc.documentElement;
    const container = doc.getElementById("sidebar-container");
    if (!container || doc.getElementById("skein-sidebar-resizer")) {
      return;
    }
    const grip = doc.createElementNS(NS, "div");
    grip.id = "skein-sidebar-resizer";
    grip.setAttribute("role", "separator");
    grip.setAttribute("aria-orientation", "vertical");
    grip.setAttribute("aria-label", "Resize the sidebar");
    container.append(grip);
    let drag = null;
    grip.addEventListener("pointerdown", e => {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const end = root.hasAttribute("skein-sidebar-end") !== (win.getComputedStyle(root).direction === "rtl");
      drag = { x0: e.screenX, w0: container.getBoundingClientRect().width, sign: end ? -1 : 1, id: e.pointerId };
      root.setAttribute("skein-resizing", "");
      root.setAttribute("skein-sidebar-held", "");
      grip.setAttribute("active", "");
    });
    grip.addEventListener("pointermove", e => {
      if (!drag || e.pointerId !== drag.id) {
        return;
      }
      const w = Math.round(Math.min(MAX_W, Math.max(MIN_W, drag.w0 + drag.sign * (e.screenX - drag.x0))));
      container.style.width = `${w}px`;
      // The reveal's margin and translate are built from this width: write
      // it with the width, or they lag a frame behind and, when they catch
      // up after the drag, the sidebar jumps out from under the pointer.
      container.style.setProperty("--skein-sidebar-w", `${w}px`);
      drag.w = w;
    });
    const stop = e => {
      if (!drag || e.pointerId !== drag.id) {
        return;
      }
      const state = win.SidebarController?._state;
      if (drag.w && state) {
        state.expandedLauncherWidth = drag.w;
      }
      drag = null;
      grip.removeAttribute("active");
      root.removeAttribute("skein-resizing");
      // Hover is not recomputed until the pointer moves again, so a still
      // pointer would let the sidebar slide away: if the pointer is over the
      // sidebar, keep it out until the pointer leaves.
      const r = container.getBoundingClientRect();
      const over = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      // By position, not mouseleave: Gecko can report a leave while it
      // recomputes hover after the capture ends.
      if (over && e.type === "pointerup") {
        const onMove = m => {
          const b = container.getBoundingClientRect();
          if (drag || (m.clientX >= b.left && m.clientX <= b.right && m.clientY >= b.top && m.clientY <= b.bottom)) {
            return;
          }
          win.removeEventListener("mousemove", onMove, true);
          root.removeAttribute("skein-sidebar-held");
        };
        win.addEventListener("mousemove", onMove, true);
      } else {
        root.removeAttribute("skein-sidebar-held");
      }
    };
    grip.addEventListener("pointerup", stop);
    grip.addEventListener("lostpointercapture", stop);
    grip.addEventListener("dblclick", () => {
      container.style.width = "";
      container.style.removeProperty("--skein-sidebar-w");
      const state = win.SidebarController?._state;
      if (state) {
        state.expandedLauncherWidth = 0;
      }
    });
  },
};
