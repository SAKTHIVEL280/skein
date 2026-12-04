/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const win = window.browsingContext.topChromeWindow;
const $ = id => document.getElementById(id);
const slides = [...document.querySelectorAll("#slides > section")];
let step = 0;

function go(n) {
  const next = Math.max(0, Math.min(slides.length - 1, n));
  document.body.dataset.dir = next >= step ? "fwd" : "back";
  step = next;
  document.body.dataset.slide = slides[step].dataset.slide;
  slides.forEach((s, i) => {
    s.toggleAttribute("current", i === step);
    s.setAttribute("aria-hidden", i !== step);
  });
  [...$("dots").children].forEach((d, i) => {
    d.setAttribute("aria-selected", i === step);
    d.tabIndex = i === step ? 0 : -1;
  });
  $("card").setAttribute("aria-labelledby", slides[step].querySelector("h1").id || "");
  $("back").hidden = step === 0;
  const last = step === slides.length - 1;
  $("next").textContent = step === 0 ? "Take the tour" : last ? "Start browsing" : "Next";
  $("skip").hidden = last;
}

function finish() {
  Services.prefs.setBoolPref("skein.welcome.done", true);
  win?.SkeinWelcome?.close();
}

function syncLayout() {
  const vertical = Services.prefs.getBoolPref("sidebar.verticalTabs", false);
  for (const b of document.querySelectorAll(".layouts button")) {
    b.setAttribute("aria-checked", String(b.dataset.vertical === String(vertical)));
  }
}

window.addEventListener("DOMContentLoaded", () => {
  slides.forEach((s, i) => {
    s.querySelector("h1").id ||= `title-${i}`;
    const dot = document.createElement("button");
    dot.setAttribute("role", "tab");
    dot.setAttribute("aria-label", `Step ${i + 1}: ${s.querySelector("h1").textContent}`);
    dot.addEventListener("click", () => go(i));
    $("dots").append(dot);
  });
  $("next").addEventListener("click", () => (step === slides.length - 1 ? finish() : go(step + 1)));
  $("back").addEventListener("click", () => go(step - 1));
  $("skip").addEventListener("click", finish);
  // A click on the dimmed window around the card skips the tour.
  document.addEventListener("click", e => e.target === document.body && finish());
  for (const b of document.querySelectorAll(".layouts button")) {
    b.addEventListener("click", () => Services.prefs.setBoolPref("sidebar.verticalTabs", b.dataset.vertical === "true"));
  }
  Services.prefs.addObserver("sidebar.verticalTabs", syncLayout);
  window.addEventListener("unload", () => Services.prefs.removeObserver("sidebar.verticalTabs", syncLayout));
  syncLayout();
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      finish();
    } else if (e.key === "ArrowRight" && !e.target.closest(".layouts")) {
      go(step + 1);
    } else if (e.key === "ArrowLeft" && !e.target.closest(".layouts")) {
      go(step - 1);
    }
  });
  document.body.toggleAttribute("motion-off", Services.prefs.getStringPref("skein.ui.motion", "smooth") === "off");
  go(0);
  $("next").focus();
  // A modal card keeps focus: whatever takes it while this window is in
  // front (the window being raised, a page focusing itself) gives it back.
  let lastFocus = $("next");
  document.addEventListener("focusin", e => (lastFocus = e.target));
  window.addEventListener("blur", () =>
    setTimeout(() => {
      const fm = Services.focus;
      if (win?.SkeinWelcome?.isOpen && fm.activeWindow === win && fm.focusedWindow !== window) {
        (lastFocus?.isConnected && !lastFocus.closest("[hidden]") ? lastFocus : $("next")).focus();
      }
    }, 0)
  );
  window.SkeinWelcomePage = { go, finish, get step() { return step; } };
});
