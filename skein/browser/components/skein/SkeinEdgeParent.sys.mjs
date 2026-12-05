/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export class SkeinEdgeParent extends JSWindowActorParent {
  receiveMessage(message) {
    if (message.name !== "Skein:Edge") {
      return;
    }
    const browser = this.browsingContext.top.embedderElement;
    const win = browser?.documentGlobal;
    // Only the page in front counts.
    if (!win?.SkeinEdge || win.gBrowser?.selectedBrowser !== browser) {
      return;
    }
    const edge = message.data?.edge;
    win.SkeinEdge.near(["top", "left", "right", "near-top", "near-left", "near-right"].includes(edge) ? edge : "");
  }
}
