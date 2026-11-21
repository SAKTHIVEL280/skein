/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// Home: the page a space shows when nothing is open. Built-in widgets (clock,
// tasks, note, focus) and widgets made by the user's agent (widgets.json in a
// skill, validated by SkeinValidator). Every widget is rendered from data with
// text nodes; nothing here evaluates content from the customization folder.

const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
const { SkeinCustomization } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");

const $ = id => document.getElementById(id);
const win = window.browsingContext.topChromeWindow;
const HOME_PREFS = ["skein.home.clock", "skein.home.tasks", "skein.home.note", "skein.home.focus"];
const on = name => Services.prefs.getBoolPref(name, true);
let spaceId = "";
let noteTimer = 0;
let minuteTimer = 0;
let pendingNote = null;

function flushNote() {
  clearTimeout(noteTimer);
  noteTimer = 0;
  if (pendingNote) {
    SkeinNotes.setNote(pendingNote.id, pendingNote.text);
    pendingNote = null;
  }
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") {
      node.className = value;
    } else if (key.startsWith("on")) {
      node.addEventListener(key.slice(2), value);
    } else if (value !== false && value !== undefined) {
      node[key] = value;
    }
  }
  node.append(...children);
  return node;
}

function duration(secs) {
  const m = Math.round(secs / 60);
  const h = Math.floor(m / 60);
  return h ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

function card(id, title, { size = "medium", accent = "", from = "", onRemove } = {}, ...body) {
  const head = el("div", { class: "card-head" }, el("h2", { textContent: title || "" }));
  if (from) {
    head.append(el("span", { class: "from", textContent: from, title: `Made by the "${from}" skill` }));
  }
  if (onRemove) {
    head.append(el("button", { class: "remove", title: "Remove from Home", ariaLabel: `Remove ${title}`, onclick: onRemove }));
  }
  const node = el("article", { class: `card ${size}` }, head, ...body);
  node.dataset.widget = id;
  if (accent) {
    node.style.setProperty("--accent", accent);
  }
  return node;
}

/* ------------------------------------------------------------ built-in */

function tasksCard(tasks) {
  const open = tasks.filter(t => !t.done);
  const input = el("input", { type: "text", placeholder: "Add a task", maxLength: 500, ariaLabel: "New task" });
  const form = el("form", {
    class: "add",
    onsubmit: e => {
      e.preventDefault();
      if (input.value.trim()) {
        SkeinNotes.addTask(spaceId, input.value);
        input.value = "";
      }
    },
  }, input);
  const list = el(
    "ul",
    { class: "tasks" },
    ...open.slice(0, 8).map(t =>
      el(
        "li",
        {},
        el("input", { type: "checkbox", class: "check", title: "Done", onchange: () => SkeinNotes.updateTask(spaceId, t.id, { done: true }) }),
        t.url ? el("a", { href: t.url, textContent: t.text, onclick: e => openLink(e, t.url) }) : el("span", { textContent: t.text })
      )
    )
  );
  const more = open.length > 8 ? el("button", { class: "link", textContent: `${open.length - 8} more in Notes`, onclick: () => win.SkeinNotesPanel?.toggle(true) }) : "";
  const empty = open.length ? "" : el("p", { class: "muted", textContent: "Nothing to do. Add a task to keep it here and in Notes." });
  return card("tasks", "Tasks", { onRemove: () => Services.prefs.setBoolPref("skein.home.tasks", false) }, form, empty, list, more);
}

function noteCard(note) {
  const area = el("textarea", { value: note, placeholder: "A note for this space. Saved as you type.", ariaLabel: "Note" });
  area.addEventListener("input", () => {
    clearTimeout(noteTimer);
    pendingNote = { id: spaceId, text: area.value };
    noteTimer = setTimeout(flushNote, 300);
  });
  return card("note", "Note", { onRemove: () => Services.prefs.setBoolPref("skein.home.note", false) }, area);
}

async function focusCard() {
  const today = await SkeinNotes.focusToday();
  const here = today[spaceId] || 0;
  const session = SkeinNotes.session;
  const body = session
    ? el("p", { class: "big", textContent: `${Math.max(1, Math.ceil((session.endsAt - Date.now()) / 60000))} min left` })
    : el("div", { class: "row" },
        el("button", { textContent: "Focus 25 min", onclick: () => SkeinNotes.startSession(25, spaceId) }),
        el("button", { textContent: "50 min", onclick: () => SkeinNotes.startSession(50, spaceId) }));
  return card(
    "focus",
    "Focus",
    { size: "small", onRemove: () => Services.prefs.setBoolPref("skein.home.focus", false) },
    el("p", { class: "muted", textContent: here ? `${duration(here)} here today` : "No time counted here today yet." }),
    body,
    session ? el("button", { class: "link", textContent: "Stop", onclick: () => SkeinNotes.stopSession() }) : ""
  );
}

/* --------------------------------------------------------- agent-made */

function openLink(event, url) {
  event.preventDefault();
  win.openTrustedLinkIn(url, event.ctrlKey || event.metaKey || event.button === 1 ? "tab" : "current");
}

function zoneTime(zone) {
  try {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", timeZone: zone || undefined }).format(new Date());
  } catch (e) {
    return "";
  }
}

function countdown(date) {
  const ms = new Date(date) - Date.now();
  if (ms <= 0) {
    return "Today";
  }
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  return days ? `${days} day${days === 1 ? "" : "s"}` : `${hours} hour${hours === 1 ? "" : "s"}`;
}

function agentCard(w) {
  const opts = { size: w.size || "medium", accent: w.accent || "", from: w.skill };
  switch (w.type) {
    case "text":
      return card(w.id, w.title, opts, el("p", { class: "text", textContent: w.text }));
    case "quote":
      return card(w.id, w.title, opts, el("blockquote", { textContent: w.text }), w.author ? el("p", { class: "muted", textContent: `— ${w.author}` }) : "");
    case "list":
      return card(w.id, w.title, opts, el("ul", { class: "plain" }, ...w.items.map(i => el("li", { textContent: i }))));
    case "links":
      return card(
        w.id,
        w.title,
        opts,
        el("ul", { class: "links" }, ...w.links.map(l => el("li", {}, el("a", { href: l.url, textContent: l.label, title: l.url, onclick: e => openLink(e, l.url) }))))
      );
    case "clock": {
      const node = el("p", { class: "big", textContent: zoneTime(w.timeZone) });
      node.dataset.zone = w.timeZone || "";
      return card(w.id, w.title || w.timeZone || "Clock", { ...opts, size: w.size || "small" }, node);
    }
    case "countdown": {
      const node = el("p", { class: "big", textContent: countdown(w.date) });
      node.dataset.until = w.date;
      return card(w.id, w.title, { ...opts, size: w.size || "small" }, node, el("p", { class: "muted", textContent: new Date(w.date).toLocaleDateString() }));
    }
  }
  return null;
}

/* ---------------------------------------------------------------- page */

function tick() {
  const now = new Date();
  $("clock").textContent = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(now);
  $("date").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(now);
  for (const node of document.querySelectorAll("[data-zone]")) {
    node.textContent = zoneTime(node.dataset.zone);
  }
  for (const node of document.querySelectorAll("[data-until]")) {
    node.textContent = countdown(node.dataset.until);
  }
}

async function render() {
  const space = SkeinSpaces.activeSpace(win) || SkeinSpaces.spaces[0];
  spaceId = space.id;
  $("space-name").textContent = space.name;
  const tint = win.document.documentElement.style.getPropertyValue("--skein-space-tint").trim();
  document.documentElement.style.setProperty("--accent", tint || "light-dark(#4f5bd5, #8b93ff)");
  $("space-sep").hidden = !space.name;
  $("clock").hidden = !on("skein.home.clock");
  const active = document.activeElement;
  if (active?.localName === "textarea" || (active?.localName === "input" && active.type === "text")) {
    return;
  }
  const data = await SkeinNotes.get(spaceId);
  const cards = [];
  if (on("skein.home.tasks")) {
    cards.push(tasksCard(data.tasks));
  }
  if (on("skein.home.note")) {
    cards.push(noteCard(data.note));
  }
  if (on("skein.home.focus")) {
    cards.push(await focusCard());
  }
  for (const w of SkeinCustomization.homeWidgets(win)) {
    const node = agentCard(w);
    if (node) {
      cards.push(node);
    }
  }
  $("grid").replaceChildren(...cards);
  $("grid").hidden = !cards.length;
  for (const box of document.querySelectorAll("#widget-menu [data-pref]")) {
    box.checked = on(box.dataset.pref);
  }
}

function toggleMenu(force) {
  const menu = $("widget-menu");
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  $("add-widget").setAttribute("aria-expanded", open);
}

window.addEventListener("DOMContentLoaded", () => {
  $("new-tab").addEventListener("click", () => win?.document.getElementById("cmd_newNavigatorTab")?.doCommand());
  $("add-widget").addEventListener("click", e => {
    e.stopPropagation();
    toggleMenu();
  });
  document.addEventListener("click", e => !$("widget-menu").contains(e.target) && toggleMenu(false));
  document.addEventListener("keydown", e => e.key === "Escape" && toggleMenu(false));
  for (const box of document.querySelectorAll("#widget-menu [data-pref]")) {
    box.addEventListener("change", () => Services.prefs.setBoolPref(box.dataset.pref, box.checked));
  }
  $("copy-prompt").addEventListener("click", () => {
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString($("agent-prompt").textContent);
    $("copy-prompt").textContent = "Copied";
    setTimeout(() => ($("copy-prompt").textContent = "Copy"), 1200);
  });

  const observer = { observe: () => render() };
  for (const topic of ["skein-notes-changed", "skein-spaces-changed", "skein-customization-changed"]) {
    Services.obs.addObserver(observer, topic);
  }
  for (const pref of HOME_PREFS) {
    Services.prefs.addObserver(pref, observer);
  }
  win.addEventListener("SkeinSpaceChanged", render);
  document.addEventListener("focusout", () => {
    flushNote();
    setTimeout(render, 0);
  });
  window.addEventListener("unload", () => {
    for (const topic of ["skein-notes-changed", "skein-spaces-changed", "skein-customization-changed"]) {
      Services.obs.removeObserver(observer, topic);
    }
    for (const pref of HOME_PREFS) {
      Services.prefs.removeObserver(pref, observer);
    }
    win.removeEventListener("SkeinSpaceChanged", render);
    clearInterval(minuteTimer);
    flushNote();
  });
  document.documentElement.toggleAttribute("motion-off", Services.prefs.getStringPref("skein.ui.motion", "smooth") === "off");
  tick();
  minuteTimer = setInterval(tick, 15_000);
  render().then(() => setTimeout(() => document.documentElement.setAttribute("settled", ""), 600));
  window.SkeinHomePage = { render };
});
