/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

// Home: the page a space shows when nothing is open. Built-in widgets (clock,
// tasks, note, focus) and widgets made by the user's agent (widgets.json in a
// skill, validated by SkeinValidator). Every widget is rendered from data with
// text nodes; nothing here evaluates content from the customization folder.

const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
const { SkeinSpaces, colorValue, spaceTheme } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
const { SkeinCustomization } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");

const $ = id => document.getElementById(id);
const win = window.browsingContext.topChromeWindow;
const HOME_PREFS = ["skein.home.clock", "skein.home.tasks", "skein.home.note", "skein.home.focus", "skein.home.scope", "skein.home.grid"];
const on = name => Services.prefs.getBoolPref(name, true);
const shared = () => Services.prefs.getStringPref("skein.home.scope", "space") === "browser";
const snapping = () => Services.prefs.getBoolPref("skein.home.grid", false);
// Tasks, note and layout of the one Home shared by every space.
const SHARED_ID = "_home";
// The key this page reads and writes: its space's id, or SHARED_ID.
let spaceId = "";
// The space this page belongs to: the space of the tab it is shown in, not
// whichever space the window happens to show. Background Home tabs of other
// spaces must never take over the space in front.
function pageSpace() {
  const browser = window.browsingContext?.top?.embedderElement;
  const tab = browser && win?.gBrowser?.getTabForBrowser(browser);
  const id = tab ? SkeinSpaces._tabSpace(win, tab) : "";
  return (id && SkeinSpaces.getSpace(id)) || SkeinSpaces.activeSpace(win) || SkeinSpaces.spaces[0];
}
let noteTimer = 0;
let minuteTimer = 0;
// Home's look and the built-in widgets' sizes, from skills (widgets.json).
let homeClock = { style: "playful", size: "medium", seconds: false, format: "auto" };
let homeBuiltins = {};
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

function card(id, title, { size = "medium", accent = "", from = "", onRemove, kind = "" } = {}, ...body) {
  const head = el("div", { class: "card-head" }, el("h2", { textContent: title || "" }));
  if (from) {
    head.append(el("span", { class: "from", textContent: from, title: `Made by the "${from}" skill` }));
  }
  if (onRemove) {
    head.append(el("button", { class: "remove", title: "Remove from Home", ariaLabel: `Remove ${title}`, onclick: onRemove }));
  }
  const node = el("article", { class: `card ${size}` }, head, ...body, el("span", { class: "resize", title: "Drag to resize", ariaHidden: "true" }));
  node.dataset.widget = id;
  node.dataset.kind = kind || id;
  node.dataset.size = size;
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
        el("input", {
          type: "checkbox",
          class: "check",
          title: "Done",
          onchange: e => {
            // Tick, strike through, then let it go.
            e.target.closest("li").classList.add("done");
            setTimeout(() => SkeinNotes.updateTask(spaceId, t.id, { done: true }), document.documentElement.dataset.motion === "off" ? 0 : 420);
          },
        }),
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

function focusRing(session) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 44 44");
  for (const cls of ["track", "fill"]) {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", 22);
    c.setAttribute("cy", 22);
    c.setAttribute("r", 19);
    c.setAttribute("pathLength", 100);
    c.setAttribute("class", cls);
    svg.append(c);
  }
  const left = Math.max(0, session.endsAt - Date.now());
  const ring = el("div", { class: "focus-ring" }, svg, el("span", { class: "focus-label" }, el("span", { class: "focus-left", textContent: `${Math.max(1, Math.ceil(left / 60000))}` }), el("span", { class: "muted", textContent: " min left" })));
  ring.querySelector(".fill").style.strokeDasharray = `${Math.max(0.5, (1 - left / (session.minutes * 60_000)) * 100)} 100`;
  return ring;
}

async function focusCard() {
  const today = await SkeinNotes.focusToday();
  const here = shared() ? Object.values(today).reduce((a, b) => a + b, 0) : today[spaceId] || 0;
  const session = SkeinNotes.session;
  const body = session
    ? focusRing(session)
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

/*
 * The clock. "playful" (the default): digits roll into place with a little
 * overshoot, the colon breathes, a light sweeps along under the time once a
 * minute and the sky icon follows the time of day. "digital", "minimal" and
 * "analog" are the other looks a skill can pick (widgets.json style.clock).
 */
function clockCard() {
  const style = homeClock.style;
  const greeting = el("p", { class: "clock-greeting" }, el("span", { class: "sky", ariaHidden: "true" }), el("span", { id: "greeting" }));
  const date = el("p", { class: "clock-date" }, el("span", { id: "date" }), el("span", { id: "space-sep", textContent: " · " }), el("span", { id: "space-name" }));
  const body = [greeting];
  if (style === "analog") {
    body.push(analogFace());
  } else {
    body.push(el("div", { class: "clock-time", id: "clock", role: "timer" }));
    if (style === "playful") {
      body.push(el("div", { class: "sweep", ariaHidden: "true" }, el("span")));
    }
  }
  body.push(date);
  const node = card("clock", "", { size: "wide", kind: "clock", onRemove: () => Services.prefs.setBoolPref("skein.home.clock", false) }, ...body);
  node.classList.add("clock-card");
  node.dataset.clockStyle = style;
  node.dataset.clockSize = homeClock.size;
  return node;
}

function analogFace() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("class", "analog");
  svg.id = "clock";
  svg.setAttribute("role", "timer");
  const add = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    svg.append(node);
    return node;
  };
  add("circle", { cx: 50, cy: 50, r: 47, class: "face" });
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    const r1 = i % 3 ? 41 : 38;
    add("line", { x1: 50 + Math.sin(a) * r1, y1: 50 - Math.cos(a) * r1, x2: 50 + Math.sin(a) * 44, y2: 50 - Math.cos(a) * 44, class: i % 3 ? "tick" : "tick major" });
  }
  add("line", { x1: 50, y1: 54, x2: 50, y2: 27, class: "hand hour" });
  add("line", { x1: 50, y1: 56, x2: 50, y2: 15, class: "hand minute" });
  add("line", { x1: 50, y1: 60, x2: 50, y2: 11, class: "hand second" });
  add("circle", { cx: 50, cy: 50, r: 2.4, class: "pin" });
  return svg;
}

/** Digits that roll: one reel of 0-9 per digit, moved to the right number. */
function setRollingTime(node, text) {
  const chars = [...text];
  const shape = chars.map(c => (/\d/.test(c) ? "d" : c)).join("");
  if (node.dataset.shape !== shape) {
    node.dataset.shape = shape;
    node.replaceChildren(
      ...chars.map(c => {
        if (/\d/.test(c)) {
          return el("span", { class: "digit" }, el("span", { class: "reel" }, ...[..."0123456789"].map(n => el("span", { textContent: n }))));
        }
        if (c === ":") {
          return el("span", { class: "colon", textContent: ":" });
        }
        return el("span", { class: c.trim() ? "suffix" : "space", textContent: c });
      })
    );
  }
  [...node.children].forEach((child, i) => {
    if (child.classList.contains("digit")) {
      child.firstChild.style.setProperty("--n", chars[i]);
    } else if (child.classList.contains("suffix")) {
      child.textContent = chars[i];
    }
  });
  node.setAttribute("aria-label", text);
}

function setText(node, text) {
  if (node && node.textContent !== text) {
    node.textContent = text;
  }
}

function skyPhase(hour) {
  return hour >= 5 && hour < 8 ? "sunrise" : hour >= 8 && hour < 17 ? "sun" : hour >= 17 && hour < 20 ? "sunset" : "moon";
}

function agentCard(w) {
  const opts = { size: w.size || "medium", accent: w.accent || "", from: w.skill, kind: "agent" };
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

function greeting(hour) {
  return hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

function tick() {
  const now = new Date();
  const clock = $("clock");
  if (clock) {
    const hour12 = homeClock.format === "12h" ? true : homeClock.format === "24h" ? false : undefined;
    if (homeClock.style === "analog") {
      const s = now.getSeconds() + now.getMilliseconds() / 1000;
      const m = now.getMinutes() + s / 60;
      const h = (now.getHours() % 12) + m / 60;
      clock.querySelector(".hour").style.transform = `rotate(${h * 30}deg)`;
      clock.querySelector(".minute").style.transform = `rotate(${m * 6}deg)`;
      clock.querySelector(".second").style.animationDelay = `-${s}s`;
      clock.setAttribute("aria-label", new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12 }).format(now));
    } else {
      const opts = { hour: "2-digit", minute: "2-digit", hour12 };
      if (homeClock.seconds) {
        opts.second = "2-digit";
      }
      const text = new Intl.DateTimeFormat(undefined, opts).format(now);
      if (clock.getAttribute("aria-label") !== text) {
        setRollingTime(clock, text);
      }
    }
    const sweep = clock.parentNode.querySelector(".sweep > span");
    if (sweep && !sweep.style.animationDelay) {
      sweep.style.animationDelay = `-${now.getSeconds() + now.getMilliseconds() / 1000}s`;
    }
    // Runs every second: touch the page only when something really changed.
    const sky = clock.parentNode.querySelector(".sky");
    const phase = skyPhase(now.getHours());
    if (sky && sky.dataset.phase !== phase) {
      sky.dataset.phase = phase;
    }
    setText($("date"), new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(now));
    setText($("greeting"), greeting(now.getHours()));
  }
  const ring = document.querySelector(".focus-ring");
  if (ring && SkeinNotes.session) {
    const { endsAt, minutes } = SkeinNotes.session;
    const left = Math.max(0, endsAt - Date.now());
    ring.querySelector(".fill").style.strokeDasharray = `${Math.max(0.5, (1 - left / (minutes * 60_000)) * 100)} 100`;
    setText(ring.querySelector(".focus-left"), `${Math.max(1, Math.ceil(left / 60000))}`);
  }
  for (const node of document.querySelectorAll("[data-zone]")) {
    node.textContent = zoneTime(node.dataset.zone);
  }
  for (const node of document.querySelectorAll("[data-until]")) {
    node.textContent = countdown(node.dataset.until);
  }
}

function paint(space) {
  const root = document.documentElement;
  const theme = spaceTheme(space.theme);
  root.style.setProperty("--accent", colorValue(space.color));
  root.style.setProperty("--accent-2", theme.color2 ? colorValue(theme.color2) : "oklch(from var(--accent) l c calc(h + 48))");
  root.style.setProperty("--amount", String(theme.style === "mono" ? 0.25 : theme.amount / 100));
  root.dataset.theme = theme.style;
  root.toggleAttribute("grain", theme.grain);
}

/** widgets.json "style" and "builtins" onto the page: data attributes and variables only. */
function applyHomeStyle(space) {
  const { style, builtins } = SkeinCustomization.homeStyle(win, shared() ? undefined : space.name);
  const root = document.documentElement;
  root.dataset.look = style.look || "glass";
  root.dataset.font = style.font || "system";
  root.dataset.motion = Services.prefs.getStringPref("skein.ui.motion", "smooth") === "off" ? "off" : style.motion || "lively";
  homeClock = { style: "playful", size: "medium", seconds: false, format: "auto", ...style.clock };
  homeBuiltins = builtins || {};
  const vars = { "--radius": style.radius, "--blur": style.blur };
  for (const [name, v] of Object.entries(vars)) {
    if (v === undefined) {
      root.style.removeProperty(name);
    } else {
      root.style.setProperty(name, `${v}px`);
    }
  }
  if (style.accent) {
    root.style.setProperty("--accent", style.accent);
  }
  // A tint gets a text colour that reads on it, whatever the tint.
  if (style.tint || style.opacity !== undefined) {
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const hex = style.tint || (dark ? "#202026" : "#ffffff");
    const op = style.opacity ?? 0.72;
    const bg = dark ? [19, 19, 22] : [246, 245, 248];
    const tint = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
    const mix = tint.map((c, i) => c * op + bg[i] * (1 - op));
    const lum = mix.map(c => c / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const light = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2] > 0.3;
    root.style.setProperty("--widget-bg", `rgb(${tint.join(" ")} / ${op})`);
    root.style.setProperty("--card-fg", light ? "#17161c" : "#f3f2f7");
    root.style.setProperty("--card-muted", light ? "rgb(23 22 28 / 0.62)" : "rgb(243 242 247 / 0.62)");
  } else {
    for (const name of ["--widget-bg", "--card-fg", "--card-muted"]) {
      root.style.removeProperty(name);
    }
  }
}

async function render() {
  const space = pageSpace();
  spaceId = shared() ? SHARED_ID : space.id;
  paint(space);
  applyHomeStyle(space);
  const active = document.activeElement;
  if (drag || active?.localName === "textarea" || (active?.localName === "input" && active.type === "text")) {
    return;
  }
  const key = spaceId;
  const [data, saved] = await Promise.all([SkeinNotes.get(key), SkeinNotes.getLayout(key)]);
  const cards = [];
  if (on("skein.home.clock")) {
    cards.push(clockCard());
  }
  if (on("skein.home.tasks")) {
    cards.push(tasksCard(data.tasks));
  }
  if (on("skein.home.note")) {
    cards.push(noteCard(data.note));
  }
  if (on("skein.home.focus")) {
    cards.push(await focusCard());
  }
  const extra = SkeinCustomization.homeWidgets(win, shared() ? undefined : space.name);
  let hidden = 0;
  for (const w of extra) {
    if (cards.length >= MAX_WIDGETS) {
      hidden++;
      continue;
    }
    const node = agentCard(w);
    if (node) {
      cards.push(node);
    }
  }
  if (hidden) {
    console.warn(`Skein Home: ${hidden} widget(s) not shown; Home holds at most ${MAX_WIDGETS}.`);
  }
  if (drag || key !== spaceId) {
    return;
  }
  for (const node of cards) {
    const b = homeBuiltins[node.dataset.kind];
    if (b?.size) {
      node.dataset.size = b.size;
      node.dataset.sized = "1";
    }
    if (b?.accent) {
      node.style.setProperty("--accent", b.accent);
    }
  }
  layout = saved;
  settleObserver.disconnect();
  $("grid").replaceChildren(...cards);
  for (const node of cards) {
    settleObserver.observe(node);
  }
  if ($("space-name")) {
    $("space-name").textContent = shared() ? "" : space.name;
    $("space-sep").hidden = !$("space-name").textContent;
  }
  tick();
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

// The whole page is the canvas. Every widget has a place: x and width as
// fractions of the canvas width, y and height in px (height 0 = as tall as
// its content). Without a saved layout the places are worked out from the
// window (clock on top, cards in centred rows); the first move or resize
// saves them. Widgets never overlap, never shrink below their minimum and
// never leave the canvas while dragged, so the page never starts scrolling
// under the pointer.
const GAP = 16;
const ROW = 16;
const COLUMNS = 12;
const PAD = 28;
const DOCK = 76;
const MAX_FRAME = 1180;
// Home holds at most this many widgets, built-in ones included (14.2 item 2).
const MAX_WIDGETS = 16;
const MIN = {
  clock: [220, 120],
  tasks: [220, 150],
  note: [200, 140],
  focus: [200, 120],
  agent: [160, 90],
};
let layout = null;
let drag = null;

const minOf = card => MIN[card.dataset.kind] || MIN.agent;

/**
 * The column grid: COLUMNS columns with GAP between them, centred on the
 * canvas. Default places, snapping and the guides all use it, so cards and
 * guides always line up.
 */
function frame(W = canvasBox().w) {
  const width = Math.max(0, Math.min(MAX_FRAME, W - 2 * PAD));
  const left = (W - width) / 2;
  const step = (width + GAP) / COLUMNS;
  return { left, width, step, col: step - GAP };
}

const snapX = (x, f) => f.left + Math.round((x - f.left) / f.step) * f.step;
const snapW = (w, f) => Math.max(1, Math.round((w + GAP) / f.step)) * f.step - GAP;
const spanOf = card =>
  ["tasks", "note", "focus"].includes(card.dataset.kind) && !card.dataset.sized ? 4 : { small: 3, medium: 4, wide: 6 }[card.dataset.size] || 4;
const clockSpan = card => (card.dataset.sized ? { small: 4, medium: 6, wide: 8 }[card.dataset.size] : { small: 4, medium: 6, large: 8 }[homeClock.size]) || 6;
const clockHeight = () => ({ analog: 232, minimal: 112 })[homeClock.style] || (homeClock.size === "large" ? 200 : homeClock.size === "small" ? 136 : 168);

function canvasBox() {
  const grid = $("grid");
  return { w: grid.clientWidth, h: Math.max(240, window.innerHeight - DOCK) };
}

function rectOf(card) {
  return { x: card.offsetLeft, y: card.offsetTop, w: card.offsetWidth, h: card.offsetHeight };
}

function overlaps(a, b) {
  return a.x < b.x + b.w + GAP - 1 && b.x < a.x + a.w + GAP - 1 && a.y < b.y + b.h + GAP - 1 && b.y < a.y + a.h + GAP - 1;
}

function hitsAny(r, others) {
  return others.some(o => overlaps(r, o));
}

function setBox(card, r) {
  const { w: W } = canvasBox();
  card.style.left = `${((r.x / W) * 100).toFixed(4)}%`;
  card.style.width = `${((r.w / W) * 100).toFixed(4)}%`;
  card.style.top = `${Math.round(r.y)}px`;
  if (r.h) {
    card.style.height = `${Math.round(r.h)}px`;
  } else {
    card.style.removeProperty("height");
  }
}

function defaultPlaces(cards) {
  const { h: H } = canvasBox();
  const f = frame();
  const places = new Map();
  const roundRow = v => Math.ceil(v / ROW) * ROW;
  let y = roundRow(Math.max(PAD, H * 0.07));
  // Narrow windows: fewer, wider columns per card.
  const scale = f.col * 3 + GAP * 2 < 200 ? 2 : 1;
  const clock = cards.find(c => c.dataset.kind === "clock");
  if (clock) {
    const span = Math.min(COLUMNS, clockSpan(clock) * scale);
    const h = clockHeight();
    places.set(clock, { x: f.left + ((COLUMNS - span) / 2) * f.step, y, w: span * f.step - GAP, h });
    y += h + 2 * ROW;
  }
  const rest = cards.filter(c => c !== clock);
  let row = [];
  let used = 0;
  const flush = () => {
    if (!row.length) {
      return;
    }
    // Spare columns go to the cards (up to two each), then the row is centred.
    for (let grow = 0; grow < 2 && used < COLUMNS; grow++) {
      for (const item of row) {
        if (used < COLUMNS) {
          item.span++;
          used++;
        }
      }
    }
    let x = f.left + ((COLUMNS - used) / 2) * f.step;
    let rowH = 0;
    for (const { card, span } of row) {
      const w = span * f.step - GAP;
      card.style.width = `${w}px`;
      card.style.removeProperty("height");
      card.style.removeProperty("min-height");
      rowH = Math.max(rowH, minOf(card)[1], card.offsetHeight);
      places.set(card, { x, y, w, h: 0 });
      x += span * f.step;
    }
    // One row, one height: the cards end on the same line.
    for (const { card } of row) {
      card.style.minHeight = `${rowH}px`;
    }
    y = roundRow(y + rowH + GAP);
    row = [];
    used = 0;
  };
  for (const card of rest) {
    const span = Math.min(COLUMNS, spanOf(card) * scale);
    if (used + span > COLUMNS) {
      flush();
    }
    row.push({ card, span });
    used += span;
  }
  flush();
  return places;
}

/**
 * No overlaps, ever: from the top down, a card that runs into one above it
 * moves down below it. Used after every layout and whenever a card's content
 * changes its height (a task added, a widget filled in).
 */
function settle() {
  const cards = [...$("grid").children].sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft);
  const placed = [];
  for (const card of cards) {
    let r = rectOf(card);
    let guard = 0;
    while (hitsAny(r, placed) && guard++ < 50) {
      const below = Math.max(...placed.filter(o => overlaps(r, o)).map(o => o.y + o.h));
      card.style.top = `${Math.ceil((below + GAP) / ROW) * ROW}px`;
      r = rectOf(card);
    }
    placed.push(r);
  }
}

let settleFrame = 0;
const settleObserver = new ResizeObserver(() => {
  if (drag || settleFrame) {
    return;
  }
  settleFrame = requestAnimationFrame(() => {
    settleFrame = 0;
    settle();
    fitHeight();
  });
});

/**
 * The free spot nearest to where the pointer wants the card, so a widget can
 * be dragged past others instead of stopping at the first one in its way.
 */
function nearestFree(want, others, step) {
  const { w: W, h: H } = canvasBox();
  let best = null;
  let bestD = Infinity;
  const maxY = Math.max(0, H - want.h);
  const maxX = Math.max(0, W - want.w);
  const s = Math.max(8, step || 16);
  for (let y = 0; y <= maxY; y += s) {
    for (let x = 0; x <= maxX; x += s) {
      const d = (x - want.x) ** 2 + (y - want.y) ** 2;
      if (d < bestD && !hitsAny({ x, y, w: want.w, h: want.h }, others)) {
        best = { x, y, w: want.w, h: want.h };
        bestD = d;
      }
    }
    // Also the exact edges, which a coarse step can miss.
    for (const x of [want.x, maxX]) {
      const cx = Math.min(Math.max(0, x), maxX);
      const d = (cx - want.x) ** 2 + (y - want.y) ** 2;
      if (d < bestD && !hitsAny({ x: cx, y, w: want.w, h: want.h }, others)) {
        best = { x: cx, y, w: want.w, h: want.h };
        bestD = d;
      }
    }
  }
  return best;
}

/** First free spot for a card of size w x h, on the column grid. */
function freeSpot(w, h, others) {
  const { h: H } = canvasBox();
  const f = frame();
  for (let y = PAD; y + h <= H; y += ROW) {
    for (let x = f.left; x + w <= f.left + f.width + 1; x += f.step) {
      if (!hitsAny({ x, y, w, h }, others)) {
        return { x, y };
      }
    }
  }
  const bottom = others.reduce((m, o) => Math.max(m, o.y + o.h), 0);
  return { x: f.left, y: Math.ceil((bottom + GAP) / ROW) * ROW };
}

function applyLayout() {
  const grid = $("grid");
  grid.classList.toggle("free", !!layout);
  const cards = [...grid.children];
  const { w: W, h: H } = canvasBox();
  if (!layout) {
    for (const [card, r] of defaultPlaces(cards)) {
      setBox(card, r);
    }
    settle();
    fitHeight();
    return;
  }
  const placed = [];
  const loose = [];
  for (const card of cards) {
    card.style.removeProperty("min-height");
    const c = layout[card.dataset.widget];
    if (!c) {
      loose.push(card);
      continue;
    }
    const [minW, minH] = minOf(card);
    const w = Math.min(W, Math.max(minW, c.w * W));
    let x = Math.min(Math.max(0, c.x * W), W - w);
    let y = Math.max(0, c.y);
    setBox(card, { x, y, w, h: c.h ? Math.max(minH, c.h) : 0 });
    let r = rectOf(card);
    // Keep everything on the canvas when the window got smaller.
    if (r.y + r.h > H && r.h <= H) {
      y = H - r.h;
      setBox(card, { x, y, w, h: c.h ? r.h : 0 });
      r = rectOf(card);
    }
    if (hitsAny(r, placed)) {
      const spot = freeSpot(r.w, r.h, placed);
      setBox(card, { x: spot.x, y: spot.y, w: r.w, h: c.h ? r.h : 0 });
      r = rectOf(card);
    }
    placed.push(r);
  }
  // Widgets turned on after the layout was saved go in the first free spot.
  const f = frame(W);
  for (const card of loose) {
    const [minW] = minOf(card);
    const w = Math.max(minW, Math.min(spanOf(card) * f.step - GAP, f.width));
    setBox(card, { x: 0, y: 0, w, h: 0 });
    const h = card.offsetHeight;
    const spot = freeSpot(w, h, placed);
    setBox(card, { x: spot.x, y: spot.y, w, h: 0 });
    placed.push(rectOf(card));
  }
  settle();
  fitHeight();
}

function fitHeight() {
  const grid = $("grid");
  const bottom = [...grid.children].reduce((m, c) => Math.max(m, c.offsetTop + c.offsetHeight), 0);
  // As tall as the window unless widgets really need more (a tiny window).
  grid.style.height = `${Math.max(canvasBox().h, bottom + GAP)}px`;
}

function snapshot() {
  const { w: W } = canvasBox();
  const out = {};
  for (const card of $("grid").children) {
    const r = rectOf(card);
    out[card.dataset.widget] = { x: r.x / W, w: r.w / W, y: Math.round(r.y), h: card.style.height ? r.h : 0 };
  }
  return out;
}

function startDrag(e) {
  const card = e.target.closest?.(".card");
  if (!card || e.button !== 0) {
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
    drag.started = true;
    drag.start = rectOf(card);
    drag.last = { ...drag.start };
    drag.others = [...grid.children].filter(c => c !== card).map(rectOf);
    drag.autoHeight = !card.style.height;
    window.getSelection()?.removeAllRanges();
    card.classList.add("dragging", drag.resizing ? "resizing" : "moving");
    grid.classList.add("arranging");
    grid.classList.toggle("snap", snapping());
    const f = frame(grid.clientWidth);
    grid.style.setProperty("--step", `${f.step}px`);
    grid.style.setProperty("--col", `${f.col}px`);
    grid.style.setProperty("--frame-left", `${f.left}px`);
    grid.style.setProperty("--frame-w", `${f.width + GAP}px`);
  }
  e.preventDefault();
  const { w: W, h: H } = canvasBox();
  const f = frame(W);
  const snap = snapping();
  const [minW, minH] = minOf(card);
  const last = drag.last;
  let next;
  if (drag.resizing) {
    let w = drag.start.w + dx;
    let h = drag.start.h + dy;
    if (snap) {
      w = snapW(w, f);
      h = Math.round(h / ROW) * ROW;
    }
    w = Math.min(Math.max(minW, w), W - last.x);
    h = Math.min(Math.max(minH, h), Math.max(minH, H - last.y));
    next = { x: last.x, y: last.y, w, h };
    if (hitsAny(next, drag.others)) {
      const tryW = { ...next, h: last.h };
      const tryH = { ...next, w: last.w };
      next = !hitsAny(tryW, drag.others) ? tryW : !hitsAny(tryH, drag.others) ? tryH : last;
    }
  } else {
    let x = drag.start.x + dx;
    let y = drag.start.y + dy;
    if (snap) {
      x = snapX(x, f);
      y = Math.round(y / ROW) * ROW;
    }
    x = Math.min(Math.max(0, x), W - last.w);
    y = Math.min(Math.max(0, y), Math.max(0, H - last.h));
    next = { x, y, w: last.w, h: last.h };
    if (hitsAny(next, drag.others)) {
      // Never through another widget: the nearest free place instead.
      next = nearestFree(next, drag.others, snap ? ROW : 8) || last;
      if (snap && next !== last) {
        const sx = snapX(next.x, f);
        if (!hitsAny({ ...next, x: sx }, drag.others) && sx <= W - next.w) {
          next = { ...next, x: sx };
        }
      }
    }
  }
  drag.last = next;
  setBox(card, { ...next, h: drag.resizing || !drag.autoHeight ? next.h : 0 });
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointer) {
    return;
  }
  const { card, started } = drag;
  drag = null;
  card.classList.remove("dragging", "moving", "resizing");
  card.classList.add("dropped");
  setTimeout(() => card.classList.remove("dropped"), 320);
  $("grid").classList.remove("arranging", "snap");
  if (!started) {
    return;
  }
  layout = snapshot();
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
  let lastSize = "";
  const relayout = () => {
    const size = `${grid.clientWidth}x${window.innerHeight}`;
    if (!drag && size !== lastSize) {
      lastSize = size;
      applyLayout();
    }
  };
  new ResizeObserver(relayout).observe(grid);
  window.addEventListener("resize", relayout);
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
  // Only this page's own space matters: re-read it when tabs change space.
  const onSpace = () => {
    const id = shared() ? SHARED_ID : pageSpace().id;
    if (id !== spaceId) {
      render();
    }
  };
  win.addEventListener("SkeinSpaceChanged", onSpace);
  document.addEventListener("visibilitychange", onSpace);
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
    win.removeEventListener("SkeinSpaceChanged", onSpace);
    clearInterval(minuteTimer);
    flushNote();
  });
  document.documentElement.toggleAttribute("motion-off", Services.prefs.getStringPref("skein.ui.motion", "smooth") === "off");
  minuteTimer = setInterval(tick, 1000);
  // Light that follows the pointer across a glass card.
  grid.addEventListener("pointermove", e => {
    const c = e.target.closest?.(".card");
    if (c && !drag) {
      const r = c.getBoundingClientRect();
      c.style.setProperty("--mx", `${e.clientX - r.left}px`);
      c.style.setProperty("--my", `${e.clientY - r.top}px`);
    }
  });
  render().then(() => setTimeout(() => document.documentElement.setAttribute("settled", ""), 700));
  window.SkeinHomePage = { render, get spaceId() { return spaceId; } };
});
