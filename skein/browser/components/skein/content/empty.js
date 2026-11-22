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
const HOME_PREFS = ["skein.home.clock", "skein.home.tasks", "skein.home.note", "skein.home.focus", "skein.home.scope", "skein.home.grid"];
const on = name => Services.prefs.getBoolPref(name, true);
const shared = () => Services.prefs.getStringPref("skein.home.scope", "space") === "browser";
const snapping = () => Services.prefs.getBoolPref("skein.home.grid", false);
// Tasks, note and layout of the one Home shared by every space.
const SHARED_ID = "_home";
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
  const node = el("article", { class: `card ${size}` }, head, ...body, el("span", { class: "resize", title: "Drag to resize", ariaHidden: "true" }));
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
  const more =
    open.length <= 8
      ? ""
      : shared()
        ? el("p", { class: "muted", textContent: `${open.length - 8} more` })
        : el("button", { class: "link", textContent: `${open.length - 8} more in Notes`, onclick: () => win.SkeinNotesPanel?.toggle(true) });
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
  const here = shared() ? Object.values(today).reduce((a, b) => a + b, 0) : today[spaceId] || 0;
  const session = SkeinNotes.session;
  const body = session
    ? el("p", { class: "big", textContent: `${Math.max(1, Math.ceil((session.endsAt - Date.now()) / 60000))} min left` })
    : el("div", { class: "row" },
        el("button", { textContent: "Focus 25 min", onclick: () => SkeinNotes.startSession(25, shared() ? "" : spaceId) }),
        el("button", { textContent: "50 min", onclick: () => SkeinNotes.startSession(50, shared() ? "" : spaceId) }));
  return card(
    "focus",
    "Focus",
    { size: "small", onRemove: () => Services.prefs.setBoolPref("skein.home.focus", false) },
    el("p", { class: "muted", textContent: here ? `${duration(here)} ${shared() ? "" : "here "}today` : shared() ? "No time counted today yet." : "No time counted here today yet." }),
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
  spaceId = shared() ? SHARED_ID : space.id;
  $("space-name").textContent = shared() ? "" : space.name;
  const tint = win.document.documentElement.style.getPropertyValue("--skein-space-tint").trim();
  document.documentElement.style.setProperty("--accent", tint || "light-dark(#4f5bd5, #8b93ff)");
  $("space-sep").hidden = !$("space-name").textContent;
  $("clock").hidden = !on("skein.home.clock");
  const active = document.activeElement;
  if (drag || active?.localName === "textarea" || (active?.localName === "input" && active.type === "text")) {
    return;
  }
  const key = spaceId;
  const [data, saved] = await Promise.all([SkeinNotes.get(key), SkeinNotes.getLayout(key)]);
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
  if (drag || key !== spaceId) {
    return;
  }
  layout = saved;
  $("grid").replaceChildren(...cards);
  $("grid").hidden = !cards.length;
  applyLayout();
  for (const box of document.querySelectorAll("#widget-menu [data-pref]")) {
    box.checked = on(box.dataset.pref);
  }
  $("snap").checked = snapping();
  $("reset-layout").hidden = !layout;
  for (const radio of document.querySelectorAll("#widget-menu [name=scope]")) {
    radio.checked = radio.value === (shared() ? "browser" : "space");
  }
}

/* -------------------------------------------------------------- layout */

// Without a saved layout the cards flow in a responsive grid. The first move
// or resize freezes every card where it is; from then on each card keeps its
// own place: x and width as fractions of the page width, y and height in px.
const GAP = 16;
const ROW = 16;
const COLUMNS = 12;
const MIN_W = 160;
const MIN_H = 72;
const FREE_MIN_WIDTH = 520;
let layout = null;
let drag = null;

const columnStep = width => (width - (COLUMNS - 1) * GAP) / COLUMNS + GAP;

function isFree() {
  return !!layout && $("grid").clientWidth >= FREE_MIN_WIDTH;
}

function applyLayout() {
  const grid = $("grid");
  const free = isFree();
  grid.classList.toggle("free", free);
  const cards = [...grid.children];
  if (!free) {
    for (const card of cards) {
      card.style.removeProperty("left");
      card.style.removeProperty("top");
      card.style.removeProperty("width");
      card.style.removeProperty("height");
    }
    grid.style.removeProperty("height");
    return;
  }
  const width = grid.clientWidth;
  const loose = [];
  for (const card of cards) {
    const c = layout[card.dataset.widget];
    if (c) {
      place(card, c);
    } else {
      loose.push(card);
    }
  }
  // Cards turned on after the layout was saved go in rows under the others.
  let y = bottom(cards.filter(c => !loose.includes(c)));
  y = y ? y + GAP : 0;
  let x = 0;
  let rowH = 0;
  const step = columnStep(width);
  for (const card of loose) {
    const w = (card.classList.contains("wide") ? 8 : 4) * step - GAP;
    if (x && x + w > width + 1) {
      x = 0;
      y += rowH + GAP;
      rowH = 0;
    }
    place(card, { x: x / width, w: w / width, y, h: 0 });
    rowH = Math.max(rowH, card.offsetHeight);
    x += w + GAP;
  }
  fitHeight();
}

function place(card, c) {
  card.style.left = `${(c.x * 100).toFixed(4)}%`;
  card.style.width = `${(c.w * 100).toFixed(4)}%`;
  card.style.top = `${c.y}px`;
  if (c.h) {
    card.style.height = `${c.h}px`;
  } else {
    card.style.removeProperty("height");
  }
}

function bottom(cards) {
  return cards.reduce((max, card) => Math.max(max, card.offsetTop + card.offsetHeight), 0);
}

function fitHeight() {
  const grid = $("grid");
  if (grid.classList.contains("free")) {
    grid.style.height = `${bottom([...grid.children]) + (drag ? 120 : 0)}px`;
  }
}

function snapshot() {
  const grid = $("grid");
  const g = grid.getBoundingClientRect();
  const out = {};
  for (const card of grid.children) {
    const r = card.getBoundingClientRect();
    out[card.dataset.widget] = { x: (r.left - g.left) / g.width, w: r.width / g.width, y: Math.round(r.top - g.top), h: 0 };
  }
  return out;
}

function readCard(card) {
  const width = $("grid").clientWidth;
  return {
    x: card.offsetLeft / width,
    w: card.offsetWidth / width,
    y: card.offsetTop,
    h: card.style.height ? card.offsetHeight : 0,
  };
}

function startDrag(e) {
  const card = e.target.closest?.(".card");
  if (!card || e.button !== 0 || $("grid").clientWidth < FREE_MIN_WIDTH) {
    return;
  }
  const resizing = e.target.classList.contains("resize");
  if (!resizing && e.target.closest("input, textarea, button, a, select, label, [contenteditable]")) {
    return;
  }
  drag = { card, resizing, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, started: false };
  try {
    card.setPointerCapture(e.pointerId);
  } catch (err) {}
  if (resizing) {
    e.preventDefault();
  }
}

function moveDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) {
    return;
  }
  const dx = e.clientX - drag.x0;
  const dy = e.clientY - drag.y0;
  const grid = $("grid");
  const { card } = drag;
  if (!drag.started) {
    if (Math.hypot(dx, dy) < 4) {
      return;
    }
    if (!layout) {
      layout = snapshot();
      applyLayout();
    }
    drag.started = true;
    drag.left = card.offsetLeft;
    drag.top = card.offsetTop;
    drag.w = card.offsetWidth;
    drag.h = card.offsetHeight;
    window.getSelection()?.removeAllRanges();
    card.classList.add("dragging");
    grid.classList.add("arranging");
    grid.classList.toggle("snap", snapping());
    const step = columnStep(grid.clientWidth);
    grid.style.setProperty("--step", `${step}px`);
    grid.style.setProperty("--col", `${step - GAP}px`);
  }
  e.preventDefault();
  const width = grid.clientWidth;
  const step = columnStep(width);
  const snap = snapping();
  if (drag.resizing) {
    let w = Math.min(Math.max(MIN_W, drag.w + dx), width - card.offsetLeft);
    let h = Math.max(MIN_H, drag.h + dy);
    if (snap) {
      w = Math.min(Math.max(1, Math.round((w + GAP) / step)) * step - GAP, width - card.offsetLeft);
      h = Math.round(h / ROW) * ROW;
    }
    card.style.width = `${w}px`;
    card.style.height = `${h}px`;
  } else {
    let x = drag.left + dx;
    let y = drag.top + dy;
    if (snap) {
      x = Math.round(x / step) * step;
      y = Math.round(y / ROW) * ROW;
    }
    card.style.left = `${Math.min(Math.max(0, x), width - card.offsetWidth)}px`;
    card.style.top = `${Math.max(0, y)}px`;
  }
  fitHeight();
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) {
    return;
  }
  const { card, started } = drag;
  drag = null;
  card.classList.remove("dragging");
  $("grid").classList.remove("arranging", "snap");
  if (!started) {
    return;
  }
  layout = { ...layout, [card.dataset.widget]: readCard(card) };
  applyLayout();
  $("reset-layout").hidden = false;
  SkeinNotes.setLayout(spaceId, layout);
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
  $("snap").addEventListener("change", () => Services.prefs.setBoolPref("skein.home.grid", $("snap").checked));
  $("reset-layout").addEventListener("click", () => {
    layout = null;
    applyLayout();
    $("reset-layout").hidden = true;
    SkeinNotes.setLayout(spaceId, null);
  });
  for (const radio of document.querySelectorAll("#widget-menu [name=scope]")) {
    radio.addEventListener("change", () => radio.checked && Services.prefs.setStringPref("skein.home.scope", radio.value));
  }
  const grid = $("grid");
  grid.addEventListener("pointerdown", startDrag);
  grid.addEventListener("pointermove", moveDrag);
  grid.addEventListener("pointerup", endDrag);
  grid.addEventListener("pointercancel", endDrag);
  grid.addEventListener("lostpointercapture", endDrag);
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (!drag && grid.clientWidth !== lastWidth) {
      lastWidth = grid.clientWidth;
      applyLayout();
    }
  }).observe(grid);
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
