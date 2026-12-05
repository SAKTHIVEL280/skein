/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tells the window when the pointer is close to the page's top or side edge,
 * so a hidden top bar or sidebar can slide out (SkeinFocus._initEdgeReveal).
 * Only a change of zone is sent; nothing about the page is.
 */
const ZONE_PX = 6;
// Heading for an edge and this close to it: if the pointer then leaves the
// window, it left through that edge. Wayland reports a leave at the last
// position seen inside, which after a quick flick is well short of the edge.
const APPROACH_PX = 96;

export class SkeinEdgeChild extends JSWindowActorChild {
  #edge = "";
  #x = -1;
  #y = -1;

  handleEvent(event) {
    // mouseout only counts when the pointer leaves the page altogether.
    if (!event.isTrusted || (event.type === "mouseout" && event.relatedTarget)) {
      return;
    }
    let edge = "";
    if (event.type === "mousemove" && !event.buttons && this.#watching()) {
      const win = this.contentWindow;
      const { clientX: x, clientY: y } = event;
      if (y <= ZONE_PX) {
        edge = "top";
      } else if (x <= ZONE_PX) {
        edge = "left";
      } else if (x >= win.innerWidth - ZONE_PX) {
        edge = "right";
      } else if (this.#y >= 0 && y < this.#y && y <= APPROACH_PX) {
        edge = "near-top";
      } else if (this.#x >= 0 && x < this.#x && x <= APPROACH_PX) {
        edge = "near-left";
      } else if (this.#x >= 0 && x > this.#x && x >= win.innerWidth - APPROACH_PX) {
        edge = "near-right";
      }
      this.#x = x;
      this.#y = y;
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
