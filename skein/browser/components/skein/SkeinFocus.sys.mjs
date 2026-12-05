/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Window chrome and focus features:
 *  - sidebar modes: always shown, compact (a narrow icon strip, Ctrl+Alt+C)
 *    and show-on-hover (hidden, slides in at the window edge, Ctrl+Alt+B)
 *  - floating new-tab bar: Ctrl+T and the new-tab button float the real
 *    address bar over the page; what you pick opens in a new tab
 *  - sidebar toolbar: with vertical tabs the navigation toolbar lives at the
 *    top of the sidebar (skein.ui.topSearchBar restores the classic top bar)
 *  - empty state: closing the last tab shows the space's Home page instead
 *    of a stray "New Tab" entry in the sidebar
 *  - Glance: open a link in a floating card from the link context menu
 *  - notes, tasks and focus per space in a panel docked beside the page
 *  - shortcuts (Ctrl+Alt+C compact, Ctrl+Alt+B show on hover, Ctrl+Alt+V
 *    split, Ctrl+Alt+N notes)
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SkeinNotes: "moz-src:///browser/components/skein/SkeinNotes.sys.mjs",
  SkeinSpaces: "moz-src:///browser/components/skein/SkeinSpaces.sys.mjs",
  SkeinCustomization: "moz-src:///browser/components/skein/SkeinCustomization.sys.mjs",
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
});

const PREF_COMPACT = "skein.focus.compact";
const PREF_FLOATING = "skein.focus.floatingNewTab";
const PREF_HIDE_SIDEBAR = "skein.focus.sidebarHidden";

const PREF_STRIP = "skein.ui.horizontalStrip";
const PREF_TOP_BAR = "skein.ui.topSearchBar";
const PREF_VERTICAL = "sidebar.verticalTabs";
const PREF_SIDEBAR_TOOLS = "skein.ui.sidebarTools";
const PREF_MEDIA = "skein.ui.mediaControls";
const PREF_NOTES = "skein.ui.notes";
const PREF_SIDEBAR_URLBAR = "skein.ui.sidebarUrlbar";
const PREF_DOMAIN_ONLY = "skein.ui.urlDomainOnly";
const NOTES_URL = "chrome://browser/content/skein/notes.html";
const WELCOME_URL = "chrome://browser/content/skein/welcome.html";
const MEDIA_ATTRS = new Set(["label", "image", "muted", "soundplaying", "activemedia-blocked", "selected"]);
const EMPTY_URL = "chrome://browser/content/skein/empty.html";

const NEW_TAB_COMMANDS = new Set(["cmd_newNavigatorTab", "cmd_newNavigatorTabNoEvent"]);

function syncRootAttrs(win) {
  const root = win.document.documentElement;
  const vertical = Services.prefs.getBoolPref(PREF_VERTICAL, false);
  root.toggleAttribute("skein-compact", Services.prefs.getBoolPref(PREF_COMPACT, false));
  root.toggleAttribute("skein-sidebar-hidden", vertical && Services.prefs.getBoolPref(PREF_HIDE_SIDEBAR, false));
  root.toggleAttribute("skein-vertical", vertical);
  root.toggleAttribute("skein-strip-open", !vertical && Services.prefs.getBoolPref(PREF_STRIP, false));
}

/** Whether the navigation toolbar belongs at the top of the sidebar. */
function wantsSidebarToolbar() {
  return (
    Services.prefs.getBoolPref(PREF_VERTICAL, false) &&
    !Services.prefs.getBoolPref(PREF_TOP_BAR, false) &&
    Services.prefs.getBoolPref("skein.ui.zen", true)
  );
}

/**
 * "Compact mode" used to mean a sidebar that hides and slides in at the edge.
 * That is now "show sidebar on hover"; compact is the narrow icon strip. Move
 * an old setting across once so nobody's sidebar changes shape on update.
 */
function migrateSidebarModes() {
  const prefs = Services.prefs;
  if (prefs.getBoolPref("skein.focus.modesMigrated", false)) {
    return;
  }
  prefs.setBoolPref("skein.focus.modesMigrated", true);
  if (prefs.prefHasUserValue(PREF_COMPACT) && prefs.getBoolPref(PREF_COMPACT, false)) {
    prefs.setBoolPref(PREF_COMPACT, false);
    prefs.setBoolPref(PREF_HIDE_SIDEBAR, true);
  }
}

function togglePref(name) {
  Services.prefs.setBoolPref(name, !Services.prefs.getBoolPref(name, false));
}

export const SkeinFocus = {
  _observing: false,

  /** Before first paint (SkeinGlue.browserWindowLoad). */
  browserWindowLoad(win) {
    migrateSidebarModes();
    syncRootAttrs(win);
    const root = win.document.documentElement;
    root.toggleAttribute("skein-sidebar-end", !Services.prefs.getBoolPref("sidebar.position_start", true));
    root.toggleAttribute("skein-topbar-pinned", Services.prefs.getBoolPref("skein.ui.topBarPinned", false));
    const hideTools = Services.prefs.getBoolPref("skein.ui.zen", true) && !Services.prefs.getBoolPref(PREF_SIDEBAR_TOOLS, false);
    root.toggleAttribute("skein-hide-tools", hideTools);
    if (win.toolbar.visible) {
      this._recordNavbarHome(win);
      this._layout(win);
    }
  },

  _recordNavbarHome(win) {
    if (!win._skeinNavbarHome) {
      const navbar = win.document.getElementById("nav-bar");
      win._skeinNavbarHome = { parent: navbar.parentNode, next: navbar.nextElementSibling };
    }
  },

  browserWindowDelayedStartup(win) {
    if (!this._observing) {
      this._observing = true;
      const refresh = () => {
        for (const w of Services.wm.getEnumerator("navigator:browser")) {
          syncRootAttrs(w);
        }
      };
      for (const pref of [PREF_COMPACT, PREF_HIDE_SIDEBAR, PREF_STRIP, PREF_VERTICAL]) {
        Services.prefs.addObserver(pref, refresh);
      }
      Services.prefs.addObserver(PREF_COMPACT, () => {
        for (const w of Services.wm.getEnumerator("navigator:browser")) {
          this._syncLauncher(w);
        }
      });
      const relayout = () => {
        for (const w of Services.wm.getEnumerator("navigator:browser")) {
          this._layout(w);
        }
      };
      Services.prefs.addObserver(PREF_TOP_BAR, relayout);
      Services.prefs.addObserver(PREF_VERTICAL, () => Services.tm.dispatchToMainThread(relayout));
    }
    migrateSidebarModes();
    this._adoptExpandOnHover();
    syncRootAttrs(win);
    this._initGlance(win);
    this._initLayout(win);
    this._initEmptyState(win);
    this._initTopBar(win);
    this._initMedia(win);
    this._initNotes(win);
    this._initWelcome(win);
    this._holdSidebar(win);
    this._initShortcuts(win);
    this._initSidebarUrlbar(win);
    this._initFirefoxKeys(win);
    this._initMotion(win);
    if (!Services.prefs.getBoolPref("skein.focus.toolbarOrder", false)) {
      Services.prefs.setBoolPref("skein.focus.toolbarOrder", true);
      const CUI = win.CustomizableUI;
      ["sidebar-button", "back-button", "forward-button", "stop-reload-button"].forEach((id, i) => {
        try {
          if (CUI.getPlacementOfWidget(id)?.area === CUI.AREA_NAVBAR) {
            CUI.moveWidgetWithinArea(id, i);
          } else {
            CUI.addWidgetToArea(id, CUI.AREA_NAVBAR, i);
          }
        } catch (e) {
          console.error(`Skein: placing ${id} failed`, e);
        }
      });
    }
    win.addEventListener("command", e => this._onCommand(win, e), true);
    win.addEventListener("keydown", e => this._onKey(win, e), true);
    // The icon strip is Firefox's collapsed launcher; whether it is collapsed
    // follows the compact setting, not whatever the session saved.
    win.setTimeout(() => this._syncLauncher(win), 0);
    this._placeDownloads(win);
    this._initOverflow(win);
  },

  /**
   * Firefox parks Firefox View and List all tabs in the overflow menu at
   * startup; Skein hides both, so the overflow button only shows when it
   * holds something you can see (skein-overflow on #nav-bar).
   */
  _initOverflow(win) {
    const hiddenHere = new Set(["firefox-view-button", "alltabs-button", "reset-pbm-toolbar-button", "vertical-spacer"]);
    const sync = () => {
      const list = win.document.getElementById("widget-overflow-list");
      const navBar = win.document.getElementById("nav-bar");
      const real = !!list && [...list.children].some(c => !hiddenHere.has(c.id) && !c.id.startsWith("customizableui-special-") && !c.hidden);
      navBar?.toggleAttribute("skein-overflow", real && navBar.hasAttribute("overflowing"));
    };
    const listener = {
      onWidgetOverflow: (node, container) => container.documentGlobal === win && win.setTimeout(sync, 0),
      onWidgetUnderflow: (node, container) => container.documentGlobal === win && win.setTimeout(sync, 0),
    };
    win.CustomizableUI.addListener(listener);
    win.addEventListener("unload", () => win.CustomizableUI.removeListener(listener), { once: true });
    const navBar = win.document.getElementById("nav-bar");
    if (navBar) {
      new win.MutationObserver(sync).observe(navBar, { attributes: true, attributeFilter: ["overflowing"] });
    }
    sync();
  },

  _syncLauncher(win) {
    const state = win.SidebarController?._state;
    if (!state || !Services.prefs.getBoolPref("skein.ui.zen", true) || !Services.prefs.getBoolPref(PREF_VERTICAL, false)) {
      return;
    }
    const expanded = !Services.prefs.getBoolPref(PREF_COMPACT, false);
    const tabs = win.gBrowser?.tabContainer;
    // Firefox can collapse its launcher on its own (expand-on-hover, the
    // Ctrl+Alt+Z fold, a restored session). Whatever did it, the sidebar is
    // put back to the mode the user chose: its state and the DOM both.
    if (state.launcherExpanded !== expanded || (tabs && tabs.hasAttribute("expanded") !== expanded)) {
      state.launcherExpanded = expanded;
    }
    win.document.getElementById("sidebar-container")?.toggleAttribute("skein-collapsed", !expanded);
    if (tabs && !win._skeinLauncherGuard) {
      win._skeinLauncherGuard = new win.MutationObserver(() => {
        const want = !Services.prefs.getBoolPref(PREF_COMPACT, false);
        if (tabs.hasAttribute("expanded") !== want && wantsSidebarToolbar() && !win._skeinLauncherQueued) {
          win._skeinLauncherQueued = true;
          win.setTimeout(() => {
            win._skeinLauncherQueued = false;
            this._syncLauncher(win);
          }, 0);
        }
      });
      win._skeinLauncherGuard.observe(tabs, { attributes: true, attributeFilter: ["expanded"] });
    }
  },

  /**
   * Firefox ESR places no downloads button anywhere in this layout, so a
   * download had nowhere to show. Put one in the toolbar once (after reload);
   * it appears while something downloads and for the rest of the session.
   */
  _placeDownloads(win) {
    if (Services.prefs.getBoolPref("skein.focus.downloadsPlaced", false)) {
      return;
    }
    const CUI = win.CustomizableUI;
    try {
      if (!CUI.getPlacementOfWidget("downloads-button")) {
        const reload = CUI.getPlacementOfWidget("stop-reload-button");
        const at = reload?.area === CUI.AREA_NAVBAR ? reload.position + 1 : undefined;
        CUI.addWidgetToArea("downloads-button", CUI.AREA_NAVBAR, at);
      }
      Services.prefs.setBoolPref("skein.focus.downloadsPlaced", true);
    } catch (e) {
      console.error("Skein: placing the downloads button failed", e);
    }
  },

  /**
   * Firefox's own "expand on hover" collapses the sidebar to icons and fights
   * Skein's hover reveal; in the Zen layout it is switched back to a normal
   * sidebar. Skein's own modes are the compact sidebar (Ctrl+Alt+C, icons)
   * and show on hover (Ctrl+Alt+B).
   */
  _adoptExpandOnHover() {
    const convert = () => {
      if (Services.prefs.getBoolPref("skein.ui.zen", true) && Services.prefs.getStringPref("sidebar.visibility", "") === "expand-on-hover") {
        Services.prefs.setStringPref("sidebar.visibility", "always-show");
        // Firefox collapsed its launcher on the way in and finishes switching
        // the mode on asynchronously; undo both once it has settled.
        for (const win of Services.wm.getEnumerator("navigator:browser")) {
          for (const delay of [50, 400]) {
            win.setTimeout(() => {
              if (win.closed || Services.prefs.getStringPref("sidebar.visibility", "") === "expand-on-hover") {
                return;
              }
              if (win.document.documentElement.hasAttribute("sidebar-expand-on-hover")) {
                win.SidebarController?.toggleExpandOnHover(false);
              }
              this._syncLauncher(win);
            }, delay);
          }
        }
      }
    };
    if (!this._watchingVisibility) {
      this._watchingVisibility = true;
      Services.prefs.addObserver("sidebar.visibility", () => Services.tm.dispatchToMainThread(convert));
    }
    convert();
  },

  _initGlance(win) {
    const doc = win.document;
    const menu = doc.getElementById("contentAreaContextMenu");
    const anchor = doc.getElementById("context-openlinkintab");
    if (!menu || !anchor) {
      return;
    }
    const item = doc.createXULElement("menuitem");
    item.id = "skein-context-glance";
    item.setAttribute("label", "Open in Glance");
    item.setAttribute("accesskey", "G");
    item.addEventListener("command", () => {
      const ctx = win.gContextMenu;
      if (ctx?.linkURL) {
        this.openGlance(win, ctx.linkURL, ctx.principal);
      }
    });
    anchor.after(item);
    menu.addEventListener("popupshowing", e => {
      if (e.target === menu) {
        item.hidden = !win.gContextMenu?.onLink || win.gContextMenu.onMailtoLink;
      }
    });
    win.gBrowser.tabContainer.addEventListener("TabSelect", e => {
      const prev = e.detail?.previousTab;
      if (prev?.hasAttribute("skein-glance") && e.target !== prev) {
        win.gBrowser.removeTab(prev, { animate: false });
      }
      this._syncGlance(win);
    });
  },

  openGlance(win, url, principal) {
    const gBrowser = win.gBrowser;
    const opener = gBrowser.selectedTab;
    const tab = gBrowser.addTab(url, {
      triggeringPrincipal: principal || Services.scriptSecurityManager.createNullPrincipal({}),
      relatedToCurrent: true,
      skipAnimation: true,
    });
    tab.setAttribute("skein-glance", "true");
    tab._skeinGlanceOpener = opener;
    gBrowser.selectedTab = tab;
    this._syncGlance(win);
  },

  closeGlance(win, keep = false) {
    const gBrowser = win.gBrowser;
    const tab = gBrowser.selectedTab;
    if (!tab.hasAttribute("skein-glance")) {
      return;
    }
    if (keep) {
      tab.removeAttribute("skein-glance");
      this._syncGlance(win);
      return;
    }
    const opener = tab._skeinGlanceOpener;
    if (opener && !opener.closing && opener.isConnected) {
      gBrowser.selectedTab = opener;
    } else {
      gBrowser.removeTab(tab, { animate: false });
    }
  },

  _syncGlance(win) {
    const doc = win.document;
    const open = win.gBrowser.selectedTab.hasAttribute("skein-glance");
    doc.documentElement.toggleAttribute("skein-glance-open", open);
    for (const t of win.gBrowser.tabs) {
      t.toggleAttribute("skein-glance-opener", open && t === win.gBrowser.selectedTab._skeinGlanceOpener);
    }
    let bar = doc.getElementById("skein-glance-bar");
    if (open && !bar) {
      const H = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      bar = H("div");
      bar.id = "skein-glance-bar";
      const expand = H("button");
      expand.textContent = "Open as tab";
      expand.addEventListener("click", () => this.closeGlance(win, true));
      const close = H("button");
      close.textContent = "Close";
      close.title = "Close (Esc)";
      close.addEventListener("click", () => this.closeGlance(win));
      bar.append(expand, close);
      doc.documentElement.append(bar);
    }
    if (bar) {
      bar.hidden = !open;
    }
  },

  _initLayout(win) {
    this._recordNavbarHome(win);
    win.addEventListener("beforecustomization", () => this._layout(win, true));
    win.addEventListener("aftercustomization", () => this._layout(win));
    this._layout(win);
    this._styleSidebarMain(win);
    this._trackCard(win);
    this._alignAppMenu(win);
  },

  /** The app menu opens to the left of its button, which is right for a
   * button at the right of a toolbar. In the sidebar the button sits at the
   * left edge, so the menu would open off the window: open it rightwards. */
  _alignAppMenu(win) {
    const PanelUI = win.PanelUI;
    if (!PanelUI || PanelUI._skeinAligned) {
      return;
    }
    PanelUI._skeinAligned = true;
    const show = PanelUI.show;
    PanelUI.show = function (...args) {
      const button = win.document.getElementById("PanelUI-menu-button");
      const panel = win.document.getElementById("appMenu-popup");
      if (button && panel) {
        const r = button.getBoundingClientRect();
        const leftHalf = r.width && r.left + r.width / 2 < win.innerWidth / 2;
        panel.setAttribute("position", leftHalf ? "bottomleft topleft" : "bottomright topright");
      }
      return show.apply(this, args);
    };
  },

  /** sidebar-main's shadow DOM is out of reach of browser CSS: adopt a sheet
   * into it. The tools splitter paints a solid bar in dark mode, and in the
   * Zen layout its history/bookmarks/settings buttons give way to the Spaces
   * footer (skein.ui.sidebarTools brings them back). */
  _styleSidebarMain(win) {
    const doc = win.document;
    const sidebarMain = doc.querySelector("sidebar-main");
    if (!sidebarMain) {
      return;
    }
    const sync = () => {
      const hide = Services.prefs.getBoolPref("skein.ui.zen", true) && !Services.prefs.getBoolPref(PREF_SIDEBAR_TOOLS, false);
      sidebarMain.toggleAttribute("skein-hide-tools", hide);
      doc.documentElement.toggleAttribute("skein-hide-tools", hide);
    };
    const apply = () => {
      const root = sidebarMain.shadowRoot;
      if (!root || root._skeinStyled) {
        return;
      }
      root._skeinStyled = true;
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(`
        #sidebar-tools-and-extensions-splitter { background-color: transparent; border-color: transparent; }
        :host([skein-hide-tools]) :is(.buttons-wrapper, #sidebar-tools-and-extensions-splitter) { display: none; }
      `);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    };
    sync();
    Services.prefs.addObserver(PREF_SIDEBAR_TOOLS, sync);
    Services.prefs.addObserver("skein.ui.zen", sync);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver(PREF_SIDEBAR_TOOLS, sync);
      Services.prefs.removeObserver("skein.ui.zen", sync);
    });
    if (sidebarMain.updateComplete) {
      sidebarMain.updateComplete.then(apply);
    } else {
      apply();
    }
  },

  /** Publishes the page card's box as --skein-card-* so overlays (the floating
   * address bar) centre on the page rather than on the whole window. */
  _trackCard(win) {
    const doc = win.document;
    const card = doc.getElementById("tabbrowser-tabbox");
    if (!card) {
      return;
    }
    const root = doc.documentElement;
    // Batched to one write per frame, and only for values that changed: a
    // custom property set on the root restyles the whole chrome.
    const last = {};
    let queued = false;
    const write = () => {
      queued = false;
      const r = card.getBoundingClientRect();
      if (!(r.width > 0)) {
        return;
      }
      const next = { x: Math.round(r.left), w: Math.round(r.width), y: Math.round(r.top), h: Math.round(r.height) };
      for (const [k, v] of Object.entries(next)) {
        if (last[k] !== v) {
          last[k] = v;
          root.style.setProperty(`--skein-card-${k}`, `${v}px`);
        }
      }
      // Where the frame's painter starts, so moving surfaces can line their
      // part of the frame paint up with it.
      const by = Math.round(doc.getElementById("browser")?.getBoundingClientRect().top || 0);
      if (last.by !== by) {
        last.by = by;
        root.style.setProperty("--skein-browser-y", `${by}px`);
      }
    };
    const update = () => {
      if (!queued) {
        queued = true;
        win.requestAnimationFrame(write);
      }
    };
    new win.ResizeObserver(update).observe(card);
    win.addEventListener("resize", update);
    win.addEventListener("transitionend", e => e.target === card && update());
    // The card can move without changing size (sidebar to the other side,
    // compact mode), which no ResizeObserver reports.
    const sidebar = doc.querySelector("sidebar-main");
    if (sidebar) {
      new win.ResizeObserver(update).observe(sidebar);
    }
    new win.MutationObserver(update).observe(root, {
      attributes: true,
      attributeFilter: ["skein-sidebar-end", "skein-compact", "skein-sidebar-hidden", "skein-sidebar-toolbar", "sizemode", "inFullscreen"],
    });
    const container = doc.getElementById("sidebar-container");
    if (container) {
      new win.MutationObserver(update).observe(container, { attributes: true, attributeFilter: ["sidebar-positionend", "hidden"] });
    }
    write();
  },

  _layout(win, forceTop = false) {
    const doc = win.document;
    const navbar = doc.getElementById("nav-bar");
    const container = doc.getElementById("sidebar-container");
    const home = win._skeinNavbarHome;
    if (!navbar || !container || !home) {
      return;
    }
    const inSidebar = !forceTop && wantsSidebarToolbar();
    if (inSidebar && navbar.parentNode !== container) {
      container.prepend(navbar);
    } else if (!inSidebar && navbar.parentNode !== home.parent) {
      home.parent.insertBefore(navbar, home.next);
    }
    doc.documentElement.toggleAttribute("skein-sidebar-toolbar", inSidebar);
    this._placeFooter(win, inSidebar);
    if (!win._skeinWidthObserver) {
      // The width lives on the sidebar element itself (only it uses it), so a
      // resize restyles the sidebar, not the whole chrome; one write a frame.
      let pending = null;
      win._skeinWidthObserver = new win.ResizeObserver(entries => {
        const target = entries[0].target;
        const w = Math.round(entries[0].borderBoxSize?.[0]?.inlineSize || target.getBoundingClientRect().width);
        if (w <= 40) {
          return;
        }
        if (!pending) {
          win.requestAnimationFrame(() => {
            if (pending.target.style.getPropertyValue("--skein-sidebar-w") !== `${pending.w}px`) {
              pending.target.style.setProperty("--skein-sidebar-w", `${pending.w}px`);
            }
            pending = null;
          });
        }
        pending = { target, w };
      });
      // No easing while the splitter is dragged: the page follows the pointer.
      const splitter = doc.getElementById("sidebar-launcher-splitter");
      if (splitter) {
        new win.MutationObserver(() =>
          doc.documentElement.toggleAttribute("skein-resizing", splitter.getAttribute("state") === "dragging")
        ).observe(splitter, { attributes: true, attributeFilter: ["state"] });
      }
    }
    win._skeinWidthObserver.disconnect();
    win._skeinWidthObserver.observe(inSidebar ? container : doc.querySelector("sidebar-main") || container);
  },

  /**
   * The spaces footer (the ⋯ menu, the space switcher, +) is a toolbar widget
   * so it can live in the toolbar with horizontal tabs. With vertical tabs it
   * sits in its own row at the bottom of the sidebar, in the normal flow: an
   * absolutely positioned footer jumped to the top whenever a skill made the
   * toolbar a containing block (a blur or a transform on #nav-bar).
   */
  _placeFooter(win, inSidebar) {
    const doc = win.document;
    const widget = doc.getElementById("skein-spaces-widget");
    const container = doc.getElementById("sidebar-container");
    if (!widget || !container) {
      return;
    }
    let footer = doc.getElementById("skein-sidebar-footer");
    if (inSidebar) {
      if (!footer) {
        footer = doc.createXULElement("toolbar");
        footer.id = "skein-sidebar-footer";
        footer.className = "browser-toolbar";
        footer.setAttribute("mode", "icons");
        footer.setAttribute("aria-label", "Spaces");
      }
      if (footer.parentNode !== container || footer.nextElementSibling) {
        container.append(footer);
      }
      if (widget.parentNode !== footer) {
        footer.append(widget);
      }
    } else if (widget.parentNode === footer) {
      const target = doc.getElementById("nav-bar-customization-target");
      const CUI = win.CustomizableUI;
      const placement = CUI.getPlacementOfWidget("skein-spaces-widget");
      let next = null;
      if (placement?.area === CUI.AREA_NAVBAR) {
        const ids = CUI.getWidgetIdsInArea(CUI.AREA_NAVBAR);
        for (const id of ids.slice(placement.position + 1)) {
          const node = doc.getElementById(id);
          if (node?.parentNode === target) {
            next = node;
            break;
          }
        }
      }
      target.insertBefore(widget, next);
    }
    if (footer) {
      footer.hidden = !inSidebar;
    }
    // CustomizableUI puts its widgets back in their toolbar when it rebuilds
    // one; follow it back to the footer.
    if (!win._skeinFooterGuard) {
      win._skeinFooterGuard = new win.MutationObserver(() => {
        if (doc.documentElement.hasAttribute("skein-sidebar-toolbar") && !doc.documentElement.hasAttribute("customizing") && widget.parentNode?.id !== "skein-sidebar-footer") {
          this._placeFooter(win, true);
        }
      });
      win._skeinFooterGuard.observe(doc.getElementById("nav-bar-customization-target"), { childList: true });
    }
  },

  /**
   * A hidden (compact) sidebar slides away when the pointer leaves it. A
   * context menu or popup opened from it takes the pointer, so keep the
   * sidebar out while any such popup is open (space menu, tab menu, folder
   * menu, rename prompts' anchors...).
   */
  _holdSidebar(win) {
    const doc = win.document;
    const root = doc.documentElement;
    const held = new Set();
    const inSidebar = node => {
      const container = doc.getElementById("sidebar-container");
      for (let n = node; n; n = n.parentNode || n.host) {
        if (n === container) {
          return true;
        }
      }
      return false;
    };
    const update = () => root.toggleAttribute("skein-sidebar-held", held.size > 0);
    win.addEventListener(
      "popupshown",
      e => {
        const popup = e.target;
        if (popup.localName === "tooltip") {
          return;
        }
        const from = popup.triggerNode || popup.anchorNode || doc.popupNode;
        if (from && inSidebar(from)) {
          held.add(popup);
          update();
        }
      },
      true
    );
    win.addEventListener(
      "popuphidden",
      e => {
        held.delete(e.target);
        for (const popup of held) {
          if (!popup.isConnected || !["open", "showing"].includes(popup.state)) {
            held.delete(popup);
          }
        }
        update();
      },
      true
    );
  },

  /** skein.ui.motion (smooth | snappy | off) scales every Skein transition;
   * skein.ui.revealDelay is how long a hidden sidebar or top bar waits
   * before sliding away once the pointer leaves. */
  _initMotion(win) {
    const root = win.document.documentElement;
    const apply = () => {
      const motion = Services.prefs.getStringPref("skein.ui.motion", "smooth");
      const scale = motion === "off" ? 0 : motion === "snappy" ? 0.6 : 1;
      const delay = Math.min(2000, Math.max(0, Services.prefs.getIntPref("skein.ui.revealDelay", 200)));
      root.style.setProperty("--skein-motion", String(scale));
      root.style.setProperty("--skein-reveal-delay", `${delay}ms`);
      root.toggleAttribute("skein-motion-off", scale === 0);
    };
    apply();
    Services.prefs.addObserver("skein.ui.motion", apply);
    Services.prefs.addObserver("skein.ui.revealDelay", apply);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver("skein.ui.motion", apply);
      Services.prefs.removeObserver("skein.ui.revealDelay", apply);
    });
  },

  /**
   * The first-run tour: a card over the whole window, in its own document so
   * no skill CSS can reach or restyle it. Shown once (skein.welcome.done),
   * never in private windows; about:skein can replay it.
   */
  _initWelcome(win) {
    const doc = win.document;
    let overlay = null;
    let returnFocus = null;
    let watchdog = 0;
    const close = () => {
      if (!overlay) {
        return;
      }
      const node = overlay;
      overlay = null;
      win.clearTimeout(watchdog);
      doc.body.inert = false;
      node.setAttribute("closing", "");
      const done = () => node.remove();
      node.addEventListener("transitionend", done, { once: true });
      win.setTimeout(done, 400);
      (returnFocus?.isConnected ? returnFocus : win.gURLBar?.inputField)?.focus?.();
    };
    const open = () => {
      if (overlay || win.PrivateBrowsingUtils?.isWindowPrivate(win)) {
        return;
      }
      returnFocus = doc.activeElement;
      overlay = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      overlay.id = "skein-welcome";
      const frame = doc.createElementNS("http://www.w3.org/1999/xhtml", "iframe");
      frame.setAttribute("src", WELCOME_URL);
      frame.setAttribute("title", "Welcome to Skein");
      overlay.appendChild(frame);
      // A modal card: the window behind it (all of <body>; the overlay sits
      // after it) takes no focus or clicks until the tour closes, so the
      // address bar or a page focusing itself cannot pull focus out.
      doc.documentElement.appendChild(overlay);
      doc.body.inert = true;
      // Into the card, onto its first button, once its page is ready.
      frame.addEventListener(
        "load",
        () => frame.contentWindow?.SkeinWelcomePage && frame.contentDocument.getElementById("next")?.focus(),
        true
      );
      // Never leave the window locked: a tour that failed to load goes away.
      watchdog = win.setTimeout(() => !frame.contentWindow?.SkeinWelcomePage && close(), 5000);
    };
    win.SkeinWelcome = { open, close, get isOpen() { return !!overlay; } };
    if (!Services.prefs.getBoolPref("skein.welcome.done", true)) {
      // Only the first window of the session, after its delayed startup:
      // that is where Firefox focuses the address bar, which would
      // otherwise pull focus back out of the card.
      const others = [...Services.wm.getEnumerator("navigator:browser")].filter(w => w !== win);
      if (!others.length) {
        const later = () => win.setTimeout(open, 300);
        if (win.gBrowserInit?.delayedStartupFinished) {
          later();
        } else {
          const obs = subject => {
            if (subject === win) {
              Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
              later();
            }
          };
          Services.obs.addObserver(obs, "browser-delayed-startup-finished");
          win.addEventListener("unload", () => {
            try {
              Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
            } catch (e) {}
          });
        }
      }
    }
  },

  /**
   * Notes, tasks and focus for the active space, in a card that slides over
   * the right side of the page (Ctrl+Alt+N, the notes button in the sidebar
   * footer, or the space menu). The page itself is chrome://.../notes.html,
   * loaded on first open. Data lives in SkeinNotes.
   */
  _initNotes(win) {
    const doc = win.document;
    const root = doc.documentElement;
    let panel = null;
    let frame = null;
    let returnFocus = null;
    const build = () => {
      panel = doc.createElementNS("http://www.w3.org/1999/xhtml", "div");
      panel.id = "skein-notes";
      panel.setAttribute("role", "complementary");
      panel.setAttribute("aria-label", "Notes and tasks");
      frame = doc.createElementNS("http://www.w3.org/1999/xhtml", "iframe");
      frame.setAttribute("src", NOTES_URL);
      frame.setAttribute("title", "Notes and tasks");
      panel.appendChild(frame);
      (doc.getElementById("browser") || doc.documentElement).appendChild(panel);
    };
    const page = () => frame?.contentWindow?.SkeinNotesPage;
    // The iframe fires load for its initial about:blank too, so wait until
    // notes.js has actually run.
    const whenReady = fn => {
      if (page()) {
        fn(page());
        return;
      }
      const onLoad = () => {
        win.setTimeout(() => {
          if (page()) {
            frame.removeEventListener("load", onLoad, true);
            fn(page());
          }
        }, 0);
      };
      frame.addEventListener("load", onLoad, true);
    };
    // Dock beside the page when the page keeps at least MIN_PAGE px;
    // otherwise float over it.
    const MIN_PAGE = 560;
    const fit = () => {
      const card = doc.getElementById("tabbrowser-tabbox");
      if (!card || !root.hasAttribute("skein-notes-open")) {
        return;
      }
      const panelW = parseFloat(win.getComputedStyle(root).getPropertyValue("--skein-notes-w")) || 340;
      const full = card.parentElement.getBoundingClientRect().right - card.getBoundingClientRect().left - 8;
      root.toggleAttribute("skein-notes-overlay", full - panelW - 16 < MIN_PAGE);
    };
    win.addEventListener("resize", fit);
    const toggle = force => {
      const open = force ?? !root.hasAttribute("skein-notes-open");
      if (open && !Services.prefs.getBoolPref(PREF_NOTES, true)) {
        return;
      }
      if (open === root.hasAttribute("skein-notes-open")) {
        if (open) {
          whenReady(p => p.focusInput());
        }
        return;
      }
      if (open) {
        if (!panel) {
          build();
        }
        returnFocus = doc.commandDispatcher.focusedElement;
        root.removeAttribute("skein-notes-overlay");
        root.setAttribute("skein-notes-open", "");
        fit();
        whenReady(p => {
          p.renderAll();
          p.focusInput();
        });
      } else {
        root.removeAttribute("skein-notes-open");
        if (panel?.contains(doc.commandDispatcher.focusedElement) || doc.activeElement === frame) {
          (returnFocus?.isConnected ? returnFocus : win.gBrowser.selectedBrowser).focus();
        }
        returnFocus = null;
      }
    };
    // A running focus session shows as a dot on the notes button, with the
    // minutes left in its tooltip.
    let sessionTimer = 0;
    const showSession = () => {
      win.clearTimeout(sessionTimer);
      const session = lazy.SkeinNotes.session;
      for (const b of doc.querySelectorAll(".skein-footer-more")) {
        b.toggleAttribute("focus-running", !!session);
        b.setAttribute(
          "tooltiptext",
          session ? `Focus: ${Math.max(1, Math.ceil((session.endsAt - Date.now()) / 60000))} min left` : "Home, notes, focus, shortcuts and more"
        );
      }
      if (session) {
        sessionTimer = win.setTimeout(showSession, 30_000);
      }
    };
    Services.obs.addObserver(showSession, "skein-notes-changed");
    win.addEventListener("unload", () => {
      Services.obs.removeObserver(showSession, "skein-notes-changed");
      win.clearTimeout(sessionTimer);
    });
    win.setTimeout(showSession, 0);
    win.SkeinNotesPanel = { toggle, get open() { return root.hasAttribute("skein-notes-open"); }, get frame() { return frame; } };
    const onPref = () => !Services.prefs.getBoolPref(PREF_NOTES, true) && toggle(false);
    Services.prefs.addObserver(PREF_NOTES, onPref);
    win.addEventListener("unload", () => Services.prefs.removeObserver(PREF_NOTES, onPref));
  },

  /**
   * Media controls at the bottom of the sidebar: when a tab you
   * are not looking at plays audio or video, a small card shows what is
   * playing with previous / play-pause / next / mute. Click the title to go
   * to the tab. skein.ui.mediaControls turns it off.
   */
  _initMedia(win) {
    const doc = win.document;
    const gBrowser = win.gBrowser;
    const H = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    const card = H("div");
    card.id = "skein-media";
    card.hidden = true;
    const icon = H("img");
    icon.className = "skein-media-icon";
    icon.alt = "";
    const text = H("button");
    text.className = "skein-media-text";
    const title = H("span");
    title.className = "skein-media-title";
    const sub = H("span");
    sub.className = "skein-media-sub";
    text.append(title, sub);
    const buttons = H("div");
    buttons.className = "skein-media-buttons";
    const button = (cls, label) => {
      const b = H("button");
      b.className = cls;
      b.title = label;
      b.setAttribute("aria-label", label);
      buttons.append(b);
      return b;
    };
    const prev = button("skein-media-prev", "Previous");
    const play = button("skein-media-play", "Play or pause");
    const next = button("skein-media-next", "Next");
    const mute = button("skein-media-mute", "Mute");
    card.append(icon, text, buttons);

    const place = () => {
      const sidebarMain = doc.querySelector("#sidebar-container > sidebar-main");
      if (sidebarMain && card.previousElementSibling !== sidebarMain) {
        sidebarMain.after(card);
      }
    };
    place();

    const controllerOf = tab => {
      try {
        return tab?.linkedBrowser?.browsingContext?.mediaController || null;
      } catch (e) {
        return null;
      }
    };
    let current = null;
    let listening = null;
    const events = ["playbackstatechange", "metadatachange", "supportedkeyschange", "deactivated"];
    const onControllerEvent = e => {
      if (e.type === "deactivated") {
        current = null;
      }
      render();
    };
    const adopt = tab => {
      if (listening) {
        events.forEach(t => listening.removeEventListener(t, onControllerEvent));
      }
      current = tab;
      listening = controllerOf(tab);
      listening && events.forEach(t => listening.addEventListener(t, onControllerEvent));
    };
    const render = () => {
      place();
      const controller = controllerOf(current);
      const show =
        Services.prefs.getBoolPref(PREF_MEDIA, true) &&
        !!current &&
        current.isConnected &&
        !current.closing &&
        !current.selected &&
        !!controller?.isActive;
      card.hidden = !show;
      doc.documentElement.toggleAttribute("skein-media", show);
      if (!show) {
        return;
      }
      let meta = {};
      try {
        meta = controller.getMetadata() || {};
      } catch (e) {}
      let host = "";
      try {
        host = current.linkedBrowser.currentURI.host;
      } catch (e) {}
      const set = (node, key, value) => node[key] !== value && (node[key] = value);
      set(title, "textContent", meta.title || current.label);
      set(sub, "textContent", meta.artist || host);
      set(card, "title", `${title.textContent}${sub.textContent ? " · " + sub.textContent : ""}`);
      const favicon = current.getAttribute("image");
      set(icon, "hidden", !favicon);
      if (favicon && icon.getAttribute("src") !== favicon) {
        icon.src = favicon;
      }
      const playing = controller.isPlaying || controller.playbackState === "playing";
      card.toggleAttribute("playing", playing);
      play.title = playing ? "Pause" : "Play";
      play.setAttribute("aria-label", play.title);
      const keys = controller.supportedKeys || [];
      prev.hidden = !keys.includes("previoustrack");
      next.hidden = !keys.includes("nexttrack");
      card.toggleAttribute("muted", current.muted);
      mute.title = current.muted ? "Unmute" : "Mute";
      mute.setAttribute("aria-label", mute.title);
    };

    text.addEventListener("click", () => current && (gBrowser.selectedTab = current));
    play.addEventListener("click", () => {
      const c = controllerOf(current);
      if (c) {
        c.isPlaying || c.playbackState === "playing" ? c.pause() : c.play();
      }
    });
    prev.addEventListener("click", () => controllerOf(current)?.prevTrack());
    next.addEventListener("click", () => controllerOf(current)?.nextTrack());
    mute.addEventListener("click", () => {
      current?.toggleMuteAudio();
      render();
    });

    const tabs = gBrowser.tabContainer;
    tabs.addEventListener("TabAttrModified", e => {
      const changed = e.detail?.changed || [];
      const tab = e.target;
      if (changed.includes("soundplaying") && tab.hasAttribute("soundplaying") && tab !== current) {
        adopt(tab);
      }
      if (changed.includes("soundplaying") || (tab === current && changed.some(c => MEDIA_ATTRS.has(c)))) {
        render();
      }
    });
    tabs.addEventListener("TabSelect", render);
    tabs.addEventListener("TabClose", e => {
      if (e.target === current) {
        adopt(null);
        render();
      }
    });
    Services.prefs.addObserver(PREF_MEDIA, render);
    win.addEventListener("unload", () => Services.prefs.removeObserver(PREF_MEDIA, render));
    win._skeinMedia = { adopt, render, card };
  },

  /**
   * Top bar: hidden until the pointer reaches the top edge of the
   * window. It is a drag handle for the window and holds the window buttons,
   * which tiling desktops (Hyprland) and the sidebar layout otherwise lack.
   */
  _initTopBar(win) {
    const doc = win.document;
    const H = tag => doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
    const bar = H("div");
    bar.id = "skein-topbar";
    const drag = H("div");
    drag.className = "skein-topbar-drag";
    drag.addEventListener("dblclick", () => toggleMaximize());
    const buttons = H("div");
    buttons.className = "skein-topbar-buttons";
    const toggleMaximize = () => {
      if (win.fullScreen) {
        win.fullScreen = false;
      } else if (win.windowState === win.STATE_MAXIMIZED) {
        win.restore();
      } else {
        win.maximize();
      }
    };
    for (const side of ["start", "end"]) {
      const fillet = H("span");
      fillet.className = `skein-topbar-fillet ${side}`;
      bar.append(fillet);
    }
    // Paints over the page card's shadow beside the bar, so the bar and the
    // sidebar read as one surface (bug report 2, 1.1).
    const bleed = H("span");
    bleed.className = "skein-topbar-bleed";
    bar.append(bleed);
    const add = (cls, label, fn) => {
      const b = H("button");
      b.className = cls;
      b.title = label;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      buttons.append(b);
    };
    const toggle = H("button");
    toggle.className = "skein-topbar-sidebar";
    toggle.title = "Show or hide the sidebar (Ctrl+Alt+B)";
    toggle.setAttribute("aria-label", "Show or hide the sidebar");
    toggle.addEventListener("click", () => togglePref(PREF_HIDE_SIDEBAR));
    bar.prepend(toggle);
    add("skein-win-min", "Minimize", () => win.minimize());
    add("skein-win-max", "Maximize", toggleMaximize);
    add("skein-win-close", "Close window", e => win.BrowserCommands.tryToCloseWindow(e));
    bar.append(drag, buttons);
    // A sibling just before the toolbox, so the bookmarks bar can reveal
    // with it in compact mode (#skein-topbar:hover + #navigator-toolbox).
    const toolbox = doc.getElementById("navigator-toolbox");
    if (toolbox) {
      toolbox.before(bar);
    } else {
      doc.documentElement.append(bar);
    }
    const root = doc.documentElement;
    const syncAttrs = () => {
      root.toggleAttribute("skein-topbar-pinned", Services.prefs.getBoolPref("skein.ui.topBarPinned", false));
      root.toggleAttribute("skein-sidebar-end", !Services.prefs.getBoolPref("sidebar.position_start", true));
    };
    syncAttrs();
    for (const pref of ["skein.ui.topBarPinned", "sidebar.position_start"]) {
      Services.prefs.addObserver(pref, syncAttrs);
      win.addEventListener("unload", () => Services.prefs.removeObserver(pref, syncAttrs));
    }
    this._initEdgeReveal(win, bar);
  },

  /**
   * Revealing the top bar and a hidden sidebar from the window edges.
   *
   * CSS hover on the few pixels the bars leave at the edge is not enough in a
   * window that is not maximized: the outermost pixels belong to the system's
   * resize border, so the pointer often never "hovers" the page. Two more
   * signals reveal them:
   *  - the pointer leaves the window through an edge (it went into the
   *    resize border, or past the screen edge on a second monitor), and
   *  - the pointer is near the edge over the page itself (SkeinEdgeChild
   *    reports it, since the page is another process).
   * Either way a short dwell applies, so brushing past an edge opens nothing.
   * The bar stays out until the pointer has been on it and leaves.
   */
  _initEdgeReveal(win, bar) {
    const doc = win.document;
    const root = doc.documentElement;
    const DWELL_MS = 120;
    const EDGE_PX = 2;
    // See SkeinEdgeChild: on Wayland the pointer leaves "at" its last position
    // inside, so an edge it was heading for and was close to counts as reached.
    const APPROACH_PX = 96;
    let timer = 0;
    let approach = "";
    let last = null;
    let outside = false;
    const sidebarEl = () =>
      root.hasAttribute("skein-sidebar-toolbar") ? doc.getElementById("sidebar-container") : doc.querySelector("sidebar-main");
    const sidebarHidden = () =>
      (root.hasAttribute("skein-compact") || root.hasAttribute("skein-sidebar-hidden")) && !root.hasAttribute("inFullscreen") && !root.hasAttribute("customizing");
    const topBarOn = () => Services.prefs.getBoolPref("skein.ui.topBar", true) && !root.hasAttribute("inDOMFullscreen") && !root.hasAttribute("customizing");
    const sideEdge = () => (Services.prefs.getBoolPref("sidebar.position_start", true) === (win.getComputedStyle(root).direction !== "rtl") ? "left" : "right");
    const targetFor = edge => (edge === "top" ? bar : sidebarEl());
    const hide = () => {
      win.clearTimeout(timer);
      timer = 0;
      root.removeAttribute("skein-edge-reveal");
      bar.removeAttribute("revealed");
    };
    const show = which => {
      const target = which === "top" ? bar : sidebarEl();
      if (!target) {
        return;
      }
      if (which === "top") {
        bar.setAttribute("revealed", "");
      }
      root.setAttribute("skein-edge-reveal", which);
      // Once the pointer has been on it, ordinary hover takes over.
      target.addEventListener("mouseleave", hide, { once: true });
    };
    const request = (edge, delay = DWELL_MS) => {
      const which = edge === "top" ? (topBarOn() ? "top" : "") : edge === sideEdge() && sidebarHidden() ? "side" : "";
      if (!which || root.getAttribute("skein-edge-reveal") === which) {
        return;
      }
      win.clearTimeout(timer);
      timer = win.setTimeout(() => show(which), delay);
    };
    const edgeOf = (x, y) => {
      if (y <= EDGE_PX) {
        return "top";
      }
      if (x <= EDGE_PX) {
        return "left";
      }
      if (x >= win.innerWidth - EDGE_PX) {
        return "right";
      }
      return "";
    };
    root.addEventListener("mouseleave", e => {
      if (e.target !== root) {
        return;
      }
      const edge = edgeOf(e.clientX, e.clientY) || approach;
      approach = "";
      last = null;
      outside = true;
      if (edge) {
        request(edge);
      } else {
        win.clearTimeout(timer);
      }
    });
    // Back inside before the dwell ran out: that was a brush, not a reach.
    root.addEventListener("mouseenter", e => {
      if (e.target !== root) {
        return;
      }
      outside = false;
      if (!root.hasAttribute("skein-edge-reveal")) {
        win.clearTimeout(timer);
        return;
      }
      // Came back somewhere other than the bar it revealed: put it away.
      win.setTimeout(() => {
        const which = root.getAttribute("skein-edge-reveal");
        if (which && !targetFor(which === "top" ? "top" : "side")?.matches(":hover")) {
          hide();
        }
      }, 50);
    });
    // Over the chrome (the strips the bars leave, the gaps around the page).
    root.addEventListener("mousemove", e => {
      const { clientX: x, clientY: y } = e;
      if (last) {
        approach =
          y < last.y && y <= APPROACH_PX ? "top"
          : x < last.x && x <= APPROACH_PX ? "left"
          : x > last.x && x >= win.innerWidth - APPROACH_PX ? "right"
          : "";
      }
      last = { x, y };
      const edge = edgeOf(x, y);
      if (edge && !e.target.closest?.("#skein-topbar, #sidebar-container, sidebar-main")) {
        request(edge);
      } else if (!edge && timer && !root.hasAttribute("skein-edge-reveal")) {
        win.clearTimeout(timer);
        timer = 0;
      }
    });
    win.SkeinEdge = {
      // From SkeinEdgeChild: the pointer is near (or left) an edge over the page.
      near(edge) {
        // The page's own "pointer left" arrives after the window's: ignore it.
        if (outside) {
          return;
        }
        if (edge.startsWith("near-")) {
          approach = edge.slice(5);
          last = null;
          return;
        }
        approach = "";
        if (edge) {
          request(edge);
          return;
        }
        win.clearTimeout(timer);
        timer = 0;
        const which = root.getAttribute("skein-edge-reveal");
        const target = which && targetFor(which === "top" ? "top" : "side");
        if (which && !target?.matches(":hover")) {
          hide();
        }
      },
      hide,
      request,
    };
  },

  _initEmptyState(win) {
    if (!win.gInitialPages.includes(EMPTY_URL)) {
      win.gInitialPages.push(EMPTY_URL);
    }
    const gBrowser = win.gBrowser;
    // The empty row stands for "this new tab": clicking it opens the bar.
    gBrowser.tabContainer.addEventListener("click", e => {
      const tab = e.button === 0 && e.target.closest?.(".tabbrowser-tab[skein-empty][selected]");
      if (tab && !e.target.closest(".tab-close-button")) {
        e.stopPropagation();
        this.showBar(win);
      }
    });
    gBrowser.tabContainer.addEventListener("TabClose", e => {
      if (e.target.hasAttribute("skein-empty")) {
        return;
      }
      win.setTimeout(() => {
        const tabs = gBrowser.tabs.filter(t => !t.closing);
        if (tabs.length === 1 && !tabs[0].pinned && !tabs[0].hasAttribute("skein-empty") && win.isBlankPageURL(tabs[0].linkedBrowser.currentURI.spec)) {
          this._makeEmpty(win, tabs[0]);
        }
      }, 0);
    });
    gBrowser.addTabsProgressListener({
      onLocationChange(browser, webProgress, request, location) {
        if (!webProgress.isTopLevel) {
          return;
        }
        const tab = gBrowser.getTabForBrowser(browser);
        // The empty page (also the home page) never shows as a tab.
        if (location.spec === EMPTY_URL) {
          tab?.setAttribute("skein-empty", "true");
          return;
        }
        if (tab?.hasAttribute("skein-empty") && !win.isBlankPageURL(location.spec)) {
          tab.removeAttribute("skein-empty");
        }
      },
    });
    // A restored tab reuses the start tab; it is no longer the empty page.
    gBrowser.tabContainer.addEventListener("SSTabRestoring", e => e.target.removeAttribute("skein-empty"));
    // A real tab opening in a space replaces that space's empty page. Only
    // that space's: every space keeps its own Home. Decided after the opener
    // is done, since the empty page is marked right after its TabOpen.
    gBrowser.tabContainer.addEventListener("TabOpen", e => {
      const opened = e.target;
      win.setTimeout(() => {
        if (opened.closing || opened.hasAttribute("skein-empty") || opened.pinned || opened.hasAttribute("skein-glance")) {
          return;
        }
        const spaces = lazy.SkeinSpaces;
        const space = spaces._tabSpace(win, opened);
        const isEmpty = x =>
          x !== opened &&
          x.hasAttribute("skein-empty") &&
          !x.closing &&
          !x.selected &&
          !x.hasAttribute("pending") &&
          x.linkedBrowser.currentURI.spec === EMPTY_URL &&
          !x.linkedBrowser.webProgress?.isLoadingDocument &&
          spaces._tabSpace(win, x) === space;
        for (const t of gBrowser.tabs.filter(isEmpty)) {
          if (gBrowser.tabs.length > 1) {
            gBrowser.removeTab(t, { animate: false });
          }
        }
      }, 0);
    });
  },

  /** Home button: show the space's Home page (the empty page), reusing one
   * that is already open in this space. */
  goHome(win) {
    const gBrowser = win.gBrowser;
    if (gBrowser.selectedTab.hasAttribute("skein-empty")) {
      return gBrowser.selectedTab;
    }
    const spaces = lazy.SkeinSpaces;
    const space = spaces.activeSpace(win);
    const existing = gBrowser.tabs.find(t => t.hasAttribute("skein-empty") && !t.closing && (!space || spaces._tabSpace(win, t) === space.id));
    const tab = existing || (space ? spaces._placeholderTab(win, space.id) : gBrowser.addTrustedTab(EMPTY_URL));
    tab.setAttribute("skein-empty", "true");
    gBrowser.selectedTab = tab;
    return tab;
  },

  _makeEmpty(win, tab) {
    tab.setAttribute("skein-empty", "true");
    tab.linkedBrowser.fixupAndLoadURIString(EMPTY_URL, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
  },

  _onCommand(win, e) {
    if (e.target?.id === "sidebar-button" && Services.prefs.getBoolPref("skein.ui.zen", true)) {
      e.stopImmediatePropagation();
      e.preventDefault();
      togglePref(Services.prefs.getBoolPref(PREF_VERTICAL, false) ? PREF_HIDE_SIDEBAR : PREF_STRIP);
      return;
    }
    if (!NEW_TAB_COMMANDS.has(e.target?.id) || !Services.prefs.getBoolPref(PREF_FLOATING, true)) {
      return;
    }
    if (win.document.documentElement.hasAttribute("inFullscreen") || win.PrivateBrowsingUtils?.isWindowPrivate(win)) {
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    this.showBar(win);
  },

  _onKey(win, e) {
    if (e.key === "Escape" && win.document.documentElement.hasAttribute("skein-glance-open")) {
      this.closeGlance(win);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && win.SkeinShortcuts?.isOpen()) {
      win.SkeinShortcuts.toggle(false);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const accel = e.ctrlKey || e.metaKey;
    // AltGr arrives as Ctrl+Alt on Windows; it types characters (c-acute,
    // n-acute...) and must reach the page.
    if (accel && e.altKey && !e.shiftKey && !e.getModifierState("AltGraph")) {
      // A skill's own binding for the same keys wins.
      if (this._skillOwnsKey(win, e)) {
        return;
      }
      const digit = /^Digit([1-9])$/.exec(e.code);
      if (digit) {
        lazy.SkeinCustomization.runCommand(win, `skein:space-${digit[1]}`);
      } else if (e.code === "BracketRight") {
        lazy.SkeinCustomization.runCommand(win, "skein:next-space");
      } else if (e.code === "BracketLeft") {
        lazy.SkeinCustomization.runCommand(win, "skein:previous-space");
      } else if (e.code === "KeyK") {
        win.SkeinShortcuts?.toggle(undefined, { instant: true });
      } else if (e.code === "KeyC") {
        togglePref(PREF_COMPACT);
      } else if (e.code === "KeyB") {
        togglePref(PREF_HIDE_SIDEBAR);
      } else if (e.code === "KeyV") {
        this.toggleSplit(win);
      } else if (e.code === "KeyN" && Services.prefs.getBoolPref(PREF_NOTES, true)) {
        win.SkeinNotesPanel?.toggle();
      } else if (e.code === "KeyF" && Services.prefs.getBoolPref("browser.tabs.groups.enabled", false)) {
        ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSidebar.sys.mjs").SkeinSidebar.newFolder(win);
      } else {
        return;
      }
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  },

  _skillOwnsKey(win, e) {
    const keys = win.document.getElementById("skein-keyset")?.children || [];
    for (const key of keys) {
      const mods = new Set((key.getAttribute("modifiers") || "").split(","));
      if (!mods.has("accel") || !mods.has("alt") || mods.has("shift") !== e.shiftKey) {
        continue;
      }
      if ((key.getAttribute("skein-key") || "").toLowerCase() === e.key.toLowerCase()) {
        return true;
      }
    }
    return false;
  },

  /**
   * The keyboard shortcuts sheet (Ctrl+Alt+K, or the keyboard button in the
   * sidebar footer): every Skein shortcut, the everyday Firefox ones, and
   * whatever the user's skills bind. Built fresh each time it opens.
   */
  /**
   * The address field in the sidebar. At rest, for a secure page, it reads as
   * the site alone ("example.com"), the way the padlock beside it already
   * vouches for; focused (click, Ctrl+L) it floats over the page with the
   * whole address. Only the text shown changes: Firefox keeps the real
   * address (untrimmedValue) for copying, editing and the identity panel. A
   * copy button shows on hover. Skein's own implementation.
   */
  _initSidebarUrlbar(win) {
    const doc = win.document;
    const urlbar = win.gURLBar;
    if (!urlbar || typeof urlbar._trimValue !== "function") {
      return;
    }
    const root = doc.documentElement;
    const siteOnly = () =>
      root.hasAttribute("skein-sidebar-toolbar") &&
      Services.prefs.getBoolPref(PREF_SIDEBAR_URLBAR, true) &&
      Services.prefs.getBoolPref(PREF_DOMAIN_ONLY, true);
    // "https://www.example.com:8443/a?b" -> "example.com:8443". Anything that
    // is not a plain secure web address keeps Firefox's own form.
    const siteOf = spec => {
      let uri;
      try {
        uri = Services.io.newURI(spec);
      } catch (e) {
        return "";
      }
      if (uri.scheme !== "https" || !uri.host) {
        return "";
      }
      const site = uri.displayHostPort;
      return /^www\.[^.]+\./.test(site) ? site.slice(4) : site;
    };
    const firefoxTrim = urlbar._trimValue;
    urlbar._trimValue = function (val) {
      const shown = firefoxTrim.call(this, val);
      const resting = !this.focused && !this.hasAttribute("breakout-extend");
      return (resting && siteOnly() && siteOf(val)) || shown;
    };
    // Re-show the address in the form that fits: whole while editing, the
    // site at rest. Only for an untouched page address, never typed text.
    const refresh = () => {
      if (urlbar.getAttribute("pageproxystate") === "valid" && !urlbar.valueIsTyped && !urlbar.searchMode) {
        urlbar.setURI({ dueToTabSwitch: true, hideSearchTerms: true });
      }
    };
    urlbar.inputField.addEventListener("focus", refresh);
    urlbar.inputField.addEventListener("blur", () => win.setTimeout(refresh, 0));
    const onPref = () => !urlbar.focused && refresh();
    Services.prefs.addObserver(PREF_DOMAIN_ONLY, onPref);
    Services.prefs.addObserver(PREF_SIDEBAR_URLBAR, onPref);
    win.addEventListener("unload", () => {
      Services.prefs.removeObserver(PREF_DOMAIN_ONLY, onPref);
      Services.prefs.removeObserver(PREF_SIDEBAR_URLBAR, onPref);
    }, { once: true });

    const actions = doc.getElementById("page-action-buttons");
    if (actions && !doc.getElementById("skein-copy-url-button")) {
      const button = doc.createXULElement("hbox");
      button.id = "skein-copy-url-button";
      button.className = "urlbar-page-action";
      button.setAttribute("role", "button");
      button.setAttribute("tooltiptext", "Copy address");
      const icon = doc.createXULElement("image");
      icon.className = "urlbar-icon";
      button.append(icon);
      actions.after(button);
      const canCopy = () => {
        const uri = win.gBrowser.currentURI;
        return !!uri && !win.isBlankPageURL(uri.spec) && !uri.spec.startsWith("chrome://browser/content/skein/");
      };
      const sync = () => button.toggleAttribute("disabled", !canCopy());
      win.gBrowser.addProgressListener({
        onLocationChange: sync,
        QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      });
      win.gBrowser.tabContainer.addEventListener("TabSelect", sync);
      sync();
      let timer = 0;
      button.addEventListener("mousedown", e => e.stopPropagation());
      button.addEventListener("click", e => {
        e.stopPropagation();
        if (e.button !== 0 || !canCopy()) {
          return;
        }
        Cc["@mozilla.org/widget/clipboardhelper;1"]
          .getService(Ci.nsIClipboardHelper)
          .copyString(win.gBrowser.currentURI.displaySpec);
        button.setAttribute("copied", "");
        button.setAttribute("tooltiptext", "Copied");
        win.clearTimeout(timer);
        timer = win.setTimeout(() => {
          button.removeAttribute("copied");
          button.setAttribute("tooltiptext", "Copy address");
        }, 1400);
      });
    }
  },

  /**
   * Firefox shortcuts whose panels do not fit Skein's layout. Ctrl+Alt+Z
   * would fold Firefox's own sidebar into an icon strip under Skein's; Skein's
   * sidebar is Ctrl+Alt+B. (Ctrl+B / Ctrl+H open as a card beside the page,
   * Ctrl+Shift+B puts the bookmarks bar above the page, and the menu bar never
   * shows, all in skein-browser.css.)
   */
  _initFirefoxKeys(win) {
    for (const id of ["toggleSidebarKb"]) {
      win.document.getElementById(id)?.setAttribute("disabled", "true");
    }
  },

  _initShortcuts(win) {
    const doc = win.document;
    const mac = lazy.AppConstants.platform === "macosx";
    const NAMES = mac
      ? { accel: "⌘", alt: "⌥", shift: "⇧", control: "⌃", meta: "⌘" }
      : { accel: "Ctrl", alt: "Alt", shift: "Shift", control: "Ctrl", meta: "Super" };
    const COMMANDS = {
      "skein:next-space": "Next space",
      "skein:previous-space": "Previous space",
      "skein:new-space": "New space",
      "skein:toggle-vertical-tabs": "Vertical or horizontal tabs",
      "skein:toggle-sidebar": "Show or hide the sidebar panel",
      "skein:open-settings": "Skein settings",
      "skein:rollback": "Undo the last look change",
    };
    const html = (tag, cls, text) => {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      if (cls) {
        node.className = cls;
      }
      if (text) {
        node.textContent = text;
      }
      return node;
    };
    const keys = combo => {
      const box = html("span", "skein-sc-keys");
      combo.forEach((k, i) => {
        if (k === "Click" || k.includes(" ")) {
          box.append(html("span", "skein-sc-join", k === "Click" ? "click" : k));
        } else {
          box.append(html("kbd", "", NAMES[k] || k));
        }
        if (mac && i < combo.length - 1) {
          box.lastChild.classList.add("skein-sc-tight");
        }
      });
      return box;
    };
    const sections = () => {
      const glance = Services.prefs.getBoolPref("skein.glance.altClick", true);
      const notes = Services.prefs.getBoolPref(PREF_NOTES, true);
      const out = [
        [
          "Browsing",
          [
            ["Search or open a site", ["accel", "T"]],
            ["Address bar", ["accel", "L"]],
            ["Close tab", ["accel", "W"]],
            ["Reopen closed tab", ["accel", "shift", "T"]],
            ["Recent tabs", ["accel", "Tab"]],
            ["Back", mac ? ["accel", "["] : ["alt", "←"]],
            ["Forward", mac ? ["accel", "]"] : ["alt", "→"]],
            ["Find in page", ["accel", "F"]],
            ["Reload", ["accel", "R"]],
          ],
        ],
        [
          "Spaces",
          [
            ["Go to space 1 to 9", ["accel", "alt", "1–9"]],
            ["Next space", ["accel", "alt", "]"]],
            ["Previous space", ["accel", "alt", "["]],
            ["Move a tab to a space", ["Drag it onto the space"]],
          ],
        ],
        [
          "Skein",
          [
            ["Compact sidebar (icons only)", ["accel", "alt", "C"]],
            ["Show sidebar on hover", ["accel", "alt", "B"]],
            ["Split view", ["accel", "alt", "V"]],
            ["New folder", ["accel", "alt", "F"]],
            notes && ["Notes and tasks", ["accel", "alt", "N"]],
            glance && ["Preview a link (Glance)", ["alt", "Click"]],
            ["Keyboard shortcuts", ["accel", "alt", "K"]],
          ].filter(Boolean),
        ],
      ];
      const custom = [...(doc.getElementById("skein-keyset")?.children || [])].map(key => {
        const command = key.getAttribute("skein-command") || "";
        const space = /^skein:space-([1-9])$/.exec(command);
        const label = space ? `Go to space ${space[1]}` : COMMANDS[command] || command;
        const mods = (key.getAttribute("modifiers") || "").split(",").filter(Boolean);
        const k = key.getAttribute("skein-key") || "";
        return [label, [...mods, k.length === 1 ? k.toUpperCase() : k]];
      });
      if (custom.length) {
        out.push(["From your skills", custom]);
      }
      return out;
    };

    const overlay = html("div");
    overlay.id = "skein-shortcuts";
    overlay.hidden = true;
    const sheet = html("div", "skein-sc-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "skein-sc-title");
    const head = html("div", "skein-sc-head");
    const title = html("h1", "", "Keyboard shortcuts");
    title.id = "skein-sc-title";
    const close = html("button", "skein-sc-close");
    close.setAttribute("aria-label", "Close");
    close.title = "Close (Esc)";
    head.append(title, close);
    const body = html("div", "skein-sc-body");
    sheet.append(head, body);
    overlay.append(sheet);
    doc.body.append(overlay);

    let returnFocus = null;
    const render = () => {
      body.replaceChildren(
        ...sections().map(([name, rows]) => {
          const section = html("section", "skein-sc-section");
          section.append(html("h2", "", name));
          for (const [label, combo] of rows) {
            const row = html("div", "skein-sc-row");
            row.append(html("span", "skein-sc-label", label), keys(combo));
            section.append(row);
          }
          return section;
        })
      );
    };
    const isOpen = () => !overlay.hidden;
    const toggle = (force, { instant = false } = {}) => {
      const open = force ?? !isOpen();
      if (open === isOpen()) {
        return;
      }
      overlay.toggleAttribute("instant", instant);
      if (open) {
        render();
        returnFocus = doc.activeElement;
        overlay.hidden = false;
        close.focus();
      } else {
        overlay.hidden = true;
        returnFocus?.focus?.();
        returnFocus = null;
      }
      doc.documentElement.toggleAttribute("skein-shortcuts-open", open);
    };
    close.addEventListener("click", () => toggle(false));
    overlay.addEventListener("mousedown", e => e.target === overlay && toggle(false));
    win.gBrowser?.tabContainer.addEventListener("TabSelect", () => toggle(false));
    win.SkeinShortcuts = { toggle, isOpen };
  },

  /**
   * One browser, one switch: private browsing is a toggle in the ⋯ menu, not
   * a second application. Turning it on opens a private window; turning it
   * off goes back to a normal window and closes the private one (its tabs and
   * data go with it, as private browsing promises).
   */
  togglePrivate(win) {
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const { BrowserWindowTracker } = ChromeUtils.importESModule("resource:///modules/BrowserWindowTracker.sys.mjs");
    if (!PrivateBrowsingUtils.isWindowPrivate(win)) {
      return win.OpenBrowserWindow({ private: true });
    }
    const normal = BrowserWindowTracker.getTopWindow({ private: false });
    if (normal) {
      normal.focus();
    } else {
      win.OpenBrowserWindow({ private: false });
    }
    win.BrowserCommands?.tryToCloseWindow ? win.BrowserCommands.tryToCloseWindow() : win.close();
    return null;
  },

  /**
   * Ctrl+Alt+V: put the current tab side by side with the next tab (or a new
   * one); pressing it again separates them. Uses Firefox's split view.
   */
  toggleSplit(win) {
    const gBrowser = win.gBrowser;
    const tab = gBrowser.selectedTab;
    if (tab.splitview) {
      tab.splitview.unsplitTabs();
      return;
    }
    if (tab.pinned || typeof gBrowser.addTabSplitView !== "function") {
      return;
    }
    const tabs = gBrowser.visibleTabs.filter(t => !t.pinned && !t.splitview && !t.hasAttribute("skein-glance"));
    let other = tabs[tabs.indexOf(tab) + 1] || tabs[tabs.indexOf(tab) - 1];
    if (!other) {
      other = gBrowser.addTrustedTab("about:newtab", { relatedToCurrent: true });
    }
    gBrowser.addTabSplitView([tab, other], { insertBefore: tab });
  },

  /**
   * New tab opens the real address bar, floating over the page, with the
   * same autofill, suggestions and search engine as Ctrl+L. Whatever is
   * picked opens in a new tab; Esc or clicking away leaves things as they were.
   */
  showBar(win) {
    const urlbar = win.gURLBar;
    const root = win.document.documentElement;
    if (!urlbar._skeinNewTabHooked) {
      urlbar._skeinNewTabHooked = true;
      const where = urlbar._whereToOpen.bind(urlbar);
      urlbar._whereToOpen = event => {
        const w = where(event);
        return root.hasAttribute("skein-newtab-mode") && w === "current" && !win.gBrowser.selectedTab.hasAttribute("skein-empty") ? "tab" : w;
      };
      const exit = () => {
        if (root.hasAttribute("skein-newtab-mode")) {
          root.removeAttribute("skein-newtab-mode");
          urlbar.handleRevert();
        }
      };
      urlbar.inputField.addEventListener("blur", () => win.setTimeout(exit, 0));
      urlbar.inputField.addEventListener(
        "keydown",
        e => {
          if (e.key === "Escape" && root.hasAttribute("skein-newtab-mode") && !urlbar.view.isOpen) {
            e.preventDefault();
            exit();
            win.gBrowser.selectedBrowser.focus();
          }
        },
        true
      );
      this._initNewTabActions(win);
    }
    root.setAttribute("skein-newtab-mode", "true");
    urlbar.value = "";
    urlbar.focus();
    urlbar.select();
    urlbar.startQuery?.({ allowAutofill: false });
    // The caret must be in the field, ready to type, whatever opened it.
    win.setTimeout(() => {
      if (root.hasAttribute("skein-newtab-mode") && win.document.activeElement !== urlbar.inputField) {
        urlbar.inputField.focus();
      }
    }, 0);
    win._skeinPlaceActions?.();
  },

  /**
   * Quick actions under the floating new-tab bar: things you might want
   * instead of a page, each with its shortcut, and the keys the bar itself
   * understands. Clicking one keeps the bar's focus until it runs.
   */
  _initNewTabActions(win) {
    const doc = win.document;
    const isPrivate = win.PrivateBrowsingUtils?.isWindowPrivate(win) ?? false;
    const root = doc.documentElement;
    const mac = lazy.AppConstants.platform === "macosx";
    const k = text => (mac ? text.replace("Ctrl+Alt+", "⌃⌥").replace("Ctrl+Shift+", "⇧⌘").replace("Ctrl+", "⌘").replace("Alt+", "⌥") : text);
    const H = (tag, cls, text) => {
      const node = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      if (cls) {
        node.className = cls;
      }
      if (text) {
        node.textContent = text;
      }
      return node;
    };
    const ICON = "chrome://browser/content/skein/icons/";
    const spaces = () => lazy.SkeinSpaces;
    const actions = [
      { id: "home", label: "Home", icon: ICON + "house.svg", run: () => this.goHome(win), when: () => Services.prefs.getBoolPref("skein.ui.homeButton", true) && !isPrivate },
      { id: "notes", label: "Notes and tasks", keys: "Ctrl+Alt+N", icon: ICON + "notebook-pen.svg", run: () => win.SkeinNotesPanel?.toggle(true), when: () => Services.prefs.getBoolPref(PREF_NOTES, true) },
      { id: "split", label: "Split view", keys: "Ctrl+Alt+V", icon: ICON + "columns-2.svg", run: () => this.toggleSplit(win), when: () => typeof win.gBrowser.addTabSplitView === "function" },
      { id: "space", label: "New space", icon: ICON + "layers.svg", run: () => spaces().promptNewSpace(win), when: () => !isPrivate },
      { id: "compact", label: "Compact sidebar", keys: "Ctrl+Alt+C", icon: ICON + "panel-left-close.svg", run: () => togglePref(PREF_COMPACT), when: () => Services.prefs.getBoolPref(PREF_VERTICAL, false) },
      { id: "hover", label: "Show sidebar on hover", keys: "Ctrl+Alt+B", icon: ICON + "panel-left-close.svg", run: () => togglePref(PREF_HIDE_SIDEBAR), when: () => Services.prefs.getBoolPref(PREF_VERTICAL, false) },
      { id: "private", label: "Private window", keys: "Ctrl+Shift+P", icon: ICON + "fingerprint.svg", run: () => this.togglePrivate(win) },
      { id: "keys", label: "All shortcuts", keys: "Ctrl+Alt+K", icon: "chrome://browser/content/skein/keyboard.svg", run: () => win.SkeinShortcuts?.toggle(true) },
    ];
    const box = H("div");
    box.id = "skein-newtab-actions";
    // In the top layer, opened after the bar, so it sits above the bar's scrim.
    box.setAttribute("popover", "manual");
    box.setAttribute("role", "toolbar");
    box.setAttribute("aria-label", "Quick actions");
    const row = H("div", "skein-nta-row");
    for (const action of actions) {
      const b = H("button", "skein-nta-action");
      b.dataset.action = action.id;
      b.setAttribute("type", "button");
      b.title = action.keys ? `${action.label} (${k(action.keys)})` : action.label;
      const icon = H("span", "skein-nta-icon");
      icon.style.backgroundImage = `url("${action.icon}")`;
      b.append(icon, H("span", "skein-nta-label", action.label));
      if (action.keys) {
        b.append(H("kbd", "", k(action.keys)));
      }
      // Keep the caret in the bar while the pointer is down.
      b.addEventListener("mousedown", e => e.preventDefault());
      b.addEventListener("click", () => {
        root.removeAttribute("skein-newtab-mode");
        win.gURLBar.handleRevert();
        win.gURLBar.view.close();
        win.gBrowser.selectedBrowser.focus();
        action.run();
      });
      action.node = b;
      row.append(b);
    }
    const hints = H("div", "skein-nta-hints");
    for (const [keys, label] of [
      ["Enter", "open"],
      [mac ? "⌥ Enter" : "Alt+Enter", "in a new tab"],
      ["→", "complete"],
      ["Esc", "close"],
    ]) {
      const hint = H("span", "skein-nta-hint");
      hint.append(H("kbd", "", keys), doc.createTextNode(" " + label));
      hints.append(hint);
    }
    box.append(row, hints);
    root.append(box);
    // Sit just under the bar and its results, which change height as you type.
    const place = () => {
      if (!root.hasAttribute("skein-newtab-mode")) {
        if (box.matches(":popover-open")) {
          box.hidePopover();
        }
        return;
      }
      // The bar enters the top layer when it is focused, which happens first.
      if (!box.matches(":popover-open")) {
        box.showPopover();
      }
      for (const action of actions) {
        action.node.hidden = action.when ? !action.when() : false;
      }
      const r = win.gURLBar.querySelector(".urlbar-background")?.getBoundingClientRect() || win.gURLBar.getBoundingClientRect();
      box.style.left = `${Math.round(r.left)}px`;
      box.style.width = `${Math.round(r.width)}px`;
      box.style.top = `${Math.round(r.bottom + 10)}px`;
    };
    new win.ResizeObserver(() => win.requestAnimationFrame(place)).observe(win.gURLBar);
    new win.MutationObserver(() => win.requestAnimationFrame(place)).observe(root, { attributes: true, attributeFilter: ["skein-newtab-mode"] });
    win._skeinPlaceActions = () => win.requestAnimationFrame(place);
  },

  hideBar(win) {
    win.document.documentElement.removeAttribute("skein-newtab-mode");
  },
};
