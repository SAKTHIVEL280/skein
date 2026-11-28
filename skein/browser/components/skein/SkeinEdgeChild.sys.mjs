/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tells the window when the pointer is close to the page's top or side edge,
 * so a hidden top bar or sidebar can slide out (SkeinFocus._initEdgeReveal).
 * Only a change of zone is sent; nothing about the page is.
 */
const ZONE_PX = 6;

export class SkeinEdgeChild extends JSWindowActorChild {
  #edge = "";

  handleEvent(event) {
    // mouseout only counts when the pointer leaves the page altogether.
    if (!event.isTrusted || (event.type === "mouseout" && event.relatedTarget)) {
      return;
    }
    let edge = "";
    if (event.type === "mousemove" && !event.buttons && this.#watching()) {
      const win = this.contentWindow;
      if (event.clientY <= ZONE_PX) {
        edge = "top";
      } else if (event.clientX <= ZONE_PX) {
        edge = "left";
      } else if (event.clientX >= win.innerWidth - ZONE_PX) {
        edge = "right";
      }
    }
    if (edge !== this.#edge) {
      this.#edge = edge;
      this.sendAsyncMessage("Skein:Edge", { edge });
    }
  }

  #watching() {
    const prefs = Services.prefs;
    return (
      prefs.getBoolPref("skein.ui.edgeReveal", true) &&
      (prefs.getBoolPref("skein.ui.topBar", true) || prefs.getBoolPref("skein.focus.compact", false) || prefs.getBoolPref("skein.focus.sidebarHidden", false))
    );
  }
}
