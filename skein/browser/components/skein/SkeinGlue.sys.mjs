/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Entry points registered in skein.manifest. Keeps the start-up order of the
 * Skein modules explicit: spaces first (customization resolves per-space
 * skill sets), then privacy, then customization.
 */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SkeinCustomization: "moz-src:///browser/components/skein/SkeinCustomization.sys.mjs",
  SkeinFocus: "moz-src:///browser/components/skein/SkeinFocus.sys.mjs",
  SkeinNotes: "moz-src:///browser/components/skein/SkeinNotes.sys.mjs",
  SkeinPrivacy: "moz-src:///browser/components/skein/SkeinPrivacy.sys.mjs",
  SkeinSidebar: "moz-src:///browser/components/skein/SkeinSidebar.sys.mjs",
  SkeinSpaces: "moz-src:///browser/components/skein/SkeinSpaces.sys.mjs",
});

const BUILTIN_SHEET = "chrome://browser/content/skein/skein-browser.css";

function loadBuiltinSheet(win) {
  if (!win._skeinBuiltinSheet) {
    win._skeinBuiltinSheet = true;
    win.windowUtils.loadSheetUsingURIString(BUILTIN_SHEET, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.loadSheetUsingURIString(containerIconSheet(), win.windowUtils.AUTHOR_SHEET);
  }
}

/** Containers may use any Skein icon ("skein-<id>", patch 0007); Firefox's
 * menus and address bar find a container's icon through these classes. */
let containerIconSheetURI = "";
function containerIconSheet() {
  if (!containerIconSheetURI) {
    const { ICONS, ICON_BASE } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinIcons.sys.mjs");
    const rules = ICONS.map(([id]) => `.identity-icon-skein-${id}{--identity-icon:url("${ICON_BASE}${id}.svg")}`).join("\n");
    containerIconSheetURI = "data:text/css;charset=utf-8," + encodeURIComponent(rules);
  }
  return containerIconSheetURI;
}

function guard(label, fn) {
  try {
    fn();
  } catch (e) {
    console.error(`Skein: ${label} failed`, e);
  }
}

export const SkeinGlue = {
  browserFirstWindowReady() {
    guard("glance actor", () =>
      ChromeUtils.registerWindowActor("SkeinGlance", {
        parent: { esModuleURI: "moz-src:///browser/components/skein/SkeinGlanceParent.sys.mjs" },
        child: {
          esModuleURI: "moz-src:///browser/components/skein/SkeinGlanceChild.sys.mjs",
          events: { click: { capture: true, mozSystemGroup: true } },
        },
        messageManagerGroups: ["browsers"],
        matches: ["http://*/*", "https://*/*"],
      })
    );
    guard("edge actor", () =>
      ChromeUtils.registerWindowActor("SkeinEdge", {
        parent: { esModuleURI: "moz-src:///browser/components/skein/SkeinEdgeParent.sys.mjs" },
        child: {
          esModuleURI: "moz-src:///browser/components/skein/SkeinEdgeChild.sys.mjs",
          events: { mousemove: { mozSystemGroup: true }, mouseout: { mozSystemGroup: true } },
        },
        messageManagerGroups: ["browsers"],
      })
    );
    guard("privacy init", () => lazy.SkeinPrivacy.browserFirstWindowReady());
    guard("customization init", () => lazy.SkeinCustomization.browserFirstWindowReady());
    guard("notes init", () => lazy.SkeinNotes.ready().catch(e => console.error("Skein: notes", e)));
  },

  /** Before the window first paints: Skein's look and layout attributes are
   * in place, so no stock Firefox frame flashes while the window opens. */
  browserWindowLoad(win) {
    guard("built-in sheet", () => loadBuiltinSheet(win));
    guard("early layout", () => lazy.SkeinFocus.browserWindowLoad(win));
  },

  browserWindowDelayedStartup(win) {
    guard("built-in sheet", () => loadBuiltinSheet(win));
    guard("focus window init", () => lazy.SkeinFocus.browserWindowDelayedStartup(win));
    guard("spaces window init", () => lazy.SkeinSpaces.browserWindowDelayedStartup(win));
    guard("sidebar window init", () => lazy.SkeinSidebar.browserWindowDelayedStartup(win));
    guard("privacy window init", () => lazy.SkeinPrivacy.browserWindowDelayedStartup(win));
    guard("customization window init", () => lazy.SkeinCustomization.browserWindowDelayedStartup(win));
  },

  browserWindowUnload(win) {
    guard("spaces window unload", () => lazy.SkeinSpaces.browserWindowUnload(win));
    guard("customization window unload", () => lazy.SkeinCustomization.browserWindowUnload(win));
  },
};
