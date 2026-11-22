/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Notes, tasks and focus time, per space. Stored in the profile
 * (skein-notes.json), never in the customization folder: agents and skills
 * cannot read them.
 *
 * Focus time: every TICK_S seconds, if a browser window is focused and the
 * user was active in the last IDLE_S seconds, the window's active space gets
 * TICK_S seconds. A focus session is a timer (endsAt) that alerts when done.
 */

import { clearInterval, clearTimeout, setInterval, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  SkeinSpaces: "moz-src:///browser/components/skein/SkeinSpaces.sys.mjs",
});

const TOPIC_CHANGED = "skein-notes-changed";
const FILE_NAME = "skein-notes.json";
const SAVE_DELAY_MS = 400;
const TICK_S = 15;
const IDLE_S = 120;
const KEEP_DAYS = 30;
const MAX_NOTE = 100_000;
const MAX_TASK = 500;
const MAX_TASKS = 500;

function today(date = new Date()) {
  const p = n => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function newId() {
  return Services.uuid.generateUUID().toString().slice(1, 9);
}

function cleanUrl(url) {
  if (typeof url !== "string" || url.length > 4096) {
    return "";
  }
  try {
    const u = new URL(url);
    return ["http:", "https:", "about:", "file:"].includes(u.protocol) ? u.href : "";
  } catch (e) {
    return "";
  }
}

const MAX_CARDS = 64;

// A Home layout: card id -> { x, w } as fractions of the page width and
// { y, h } in CSS pixels (h 0 = as tall as its content).
function cleanLayout(cards) {
  if (!cards || typeof cards !== "object" || Array.isArray(cards)) {
    return null;
  }
  const out = {};
  for (const [id, c] of Object.entries(cards).slice(0, MAX_CARDS)) {
    if (typeof id !== "string" || id.length > 80 || !c || typeof c !== "object") {
      continue;
    }
    const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
    const x = num(c.x, 0, 1), w = num(c.w, 0.05, 1), y = num(c.y, 0, 20000), h = num(c.h, 0, 4000);
    if (x === null || w === null || y === null) {
      continue;
    }
    out[id] = { x: Math.min(x, 1 - w), w, y: Math.round(y), h: Math.round(h || 0) };
  }
  return Object.keys(out).length ? out : null;
}

function emptySpace() {
  return { note: "", tasks: [] };
}

export const SkeinNotes = {
  TOPIC_CHANGED,
  _data: null,
  _ready: null,
  _saveTimer: 0,
  _tickTimer: 0,
  _sessionTimer: 0,

  get path() {
    return PathUtils.join(PathUtils.profileDir, FILE_NAME);
  },

  /** Load once; every public call awaits this. */
  ready() {
    if (!this._ready) {
      this._ready = this._load();
    }
    return this._ready;
  },

  async _load() {
    let raw = null;
    try {
      raw = await IOUtils.readJSON(this.path);
    } catch (e) {}
    this._data = this._sanitize(raw);
    this._startTracking();
    this._armSession();
    Services.obs.addObserver(this, "profile-before-change");
  },

  _sanitize(raw) {
    const data = { version: 1, spaces: {}, focus: { days: {} }, session: null, layouts: {} };
    if (!raw || typeof raw !== "object") {
      return data;
    }
    for (const [id, s] of Object.entries(raw.spaces || {})) {
      if (typeof id !== "string" || !s || typeof s !== "object") {
        continue;
      }
      data.spaces[id] = {
        note: typeof s.note === "string" ? s.note.slice(0, MAX_NOTE) : "",
        tasks: (Array.isArray(s.tasks) ? s.tasks : [])
          .filter(t => t && typeof t.text === "string")
          .slice(0, MAX_TASKS)
          .map(t => ({
            id: typeof t.id === "string" ? t.id : newId(),
            text: t.text.slice(0, MAX_TASK),
            done: !!t.done,
            url: cleanUrl(t.url),
            created: Number(t.created) || Date.now(),
            doneAt: t.done ? Number(t.doneAt) || 0 : 0,
          })),
      };
    }
    for (const [key, cards] of Object.entries(raw.layouts || {}).slice(0, 200)) {
      const clean = cleanLayout(cards);
      if (typeof key === "string" && key.length <= 64 && clean) {
        data.layouts[key] = clean;
      }
    }
    const days = raw.focus?.days;
    if (days && typeof days === "object") {
      const keep = Object.keys(days).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-KEEP_DAYS);
      for (const d of keep) {
        data.focus.days[d] = {};
        for (const [id, secs] of Object.entries(days[d] || {})) {
          if (Number.isFinite(secs) && secs > 0) {
            data.focus.days[d][id] = Math.round(secs);
          }
        }
      }
    }
    const s = raw.session;
    if (s && Number.isFinite(s.endsAt) && Number.isFinite(s.minutes) && s.endsAt > Date.now()) {
      data.session = { endsAt: s.endsAt, minutes: s.minutes, spaceId: typeof s.spaceId === "string" ? s.spaceId : "" };
    }
    return data;
  },

  _changed() {
    Services.obs.notifyObservers(null, TOPIC_CHANGED);
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  },

  async flush() {
    clearTimeout(this._saveTimer);
    this._saveTimer = 0;
    if (!this._data) {
      return;
    }
    await IOUtils.writeJSON(this.path, this._data, { tmpPath: this.path + ".tmp" });
  },

  observe(subject, topic) {
    if (topic === "profile-before-change") {
      Services.obs.removeObserver(this, "profile-before-change");
      clearInterval(this._tickTimer);
      clearTimeout(this._sessionTimer);
      if (this._saveTimer) {
        IOUtils.writeJSON(this.path, this._data, { tmpPath: this.path + ".tmp" }).catch(() => {});
      }
    }
  },

  _space(spaceId) {
    if (!this._data.spaces[spaceId]) {
      this._data.spaces[spaceId] = emptySpace();
    }
    return this._data.spaces[spaceId];
  },

  /* ----------------------------------------------------------- notes */

  async get(spaceId) {
    await this.ready();
    const s = this._data.spaces[spaceId] || emptySpace();
    return { note: s.note, tasks: s.tasks.map(t => ({ ...t })) };
  },

  async setNote(spaceId, text) {
    await this.ready();
    this._space(spaceId).note = String(text).slice(0, MAX_NOTE);
    this._changed();
  },

  /* ---------------------------------------------------------- layout */

  async getLayout(key) {
    await this.ready();
    const l = this._data.layouts[key];
    return l ? structuredClone(l) : null;
  },

  async setLayout(key, cards) {
    await this.ready();
    const clean = cleanLayout(cards);
    if (clean) {
      this._data.layouts[key] = clean;
    } else {
      delete this._data.layouts[key];
    }
    this._changed();
  },

  /* ----------------------------------------------------------- tasks */

  async addTask(spaceId, text, url = "") {
    await this.ready();
    const tasks = this._space(spaceId).tasks;
    text = String(text).trim().slice(0, MAX_TASK);
    if (!text || tasks.length >= MAX_TASKS) {
      return null;
    }
    const task = { id: newId(), text, done: false, url: cleanUrl(url), created: Date.now(), doneAt: 0 };
    const firstDone = tasks.findIndex(t => t.done);
    tasks.splice(firstDone < 0 ? tasks.length : firstDone, 0, task);
    this._changed();
    return task.id;
  },

  async updateTask(spaceId, id, { text, done } = {}) {
    await this.ready();
    const tasks = this._space(spaceId).tasks;
    const task = tasks.find(t => t.id === id);
    if (!task) {
      return;
    }
    if (typeof text === "string") {
      text = text.trim().slice(0, MAX_TASK);
      if (!text) {
        tasks.splice(tasks.indexOf(task), 1);
        this._changed();
        return;
      }
      task.text = text;
    }
    if (typeof done === "boolean" && done !== task.done) {
      task.done = done;
      task.doneAt = done ? Date.now() : 0;
      tasks.splice(tasks.indexOf(task), 1);
      // Newly done tasks go to the top of the done group; reopened ones to
      // the end of the open group. Both are the group boundary.
      const firstDone = tasks.findIndex(t => t.done);
      tasks.splice(firstDone < 0 ? tasks.length : firstDone, 0, task);
    }
    this._changed();
  },

  async removeTask(spaceId, id) {
    await this.ready();
    const tasks = this._space(spaceId).tasks;
    const i = tasks.findIndex(t => t.id === id);
    if (i >= 0) {
      tasks.splice(i, 1);
      this._changed();
    }
  },

  /** Move task `id` to just before `beforeId` (or to the end of its group). */
  async moveTask(spaceId, id, beforeId) {
    await this.ready();
    const tasks = this._space(spaceId).tasks;
    const task = tasks.find(t => t.id === id);
    if (!task || id === beforeId) {
      return;
    }
    tasks.splice(tasks.indexOf(task), 1);
    const before = tasks.find(t => t.id === beforeId);
    let at = before && before.done === task.done ? tasks.indexOf(before) : -1;
    if (at < 0) {
      const firstDone = tasks.findIndex(t => t.done);
      at = task.done || firstDone < 0 ? tasks.length : firstDone;
    }
    tasks.splice(at, 0, task);
    this._changed();
  },

  async clearDone(spaceId) {
    await this.ready();
    const s = this._space(spaceId);
    const before = s.tasks.length;
    s.tasks = s.tasks.filter(t => !t.done);
    if (s.tasks.length !== before) {
      this._changed();
    }
  },

  /** Note and tasks as Markdown, for pasting into an issue or a commit. */
  async markdown(spaceId, title = "") {
    const { note, tasks } = await this.get(spaceId);
    const lines = [];
    if (title) {
      lines.push(`## ${title}`, "");
    }
    for (const t of tasks) {
      const text = t.url ? `[${t.text}](${t.url})` : t.text;
      lines.push(`- [${t.done ? "x" : " "}] ${text}`);
    }
    if (note.trim()) {
      if (tasks.length) {
        lines.push("");
      }
      lines.push(note.trim());
    }
    return lines.join("\n") + "\n";
  },

  /* ----------------------------------------------------------- focus */

  _activeBrowserWindow() {
    const win = Services.focus.activeWindow;
    return win && win.gBrowser && !win.closed ? win : null;
  },

  _idleSeconds() {
    try {
      return Cc["@mozilla.org/widget/useridleservice;1"].getService(Ci.nsIUserIdleService).idleTime / 1000;
    } catch (e) {
      return 0;
    }
  },

  _startTracking() {
    clearInterval(this._tickTimer);
    this._tickTimer = setInterval(() => this.tick(), TICK_S * 1000);
  },

  /** Count TICK_S seconds of focus for the focused window's space. */
  tick(seconds = TICK_S) {
    const win = this._activeBrowserWindow();
    if (!win || this._idleSeconds() > IDLE_S) {
      return false;
    }
    const space = lazy.SkeinSpaces.activeSpace(win);
    if (!space) {
      return false;
    }
    const day = today();
    const days = this._data.focus.days;
    days[day] = days[day] || {};
    days[day][space.id] = (days[day][space.id] || 0) + seconds;
    const keys = Object.keys(days).sort();
    while (keys.length > KEEP_DAYS) {
      delete days[keys.shift()];
    }
    this._changed();
    return true;
  },

  /** Seconds of focus today, per space id. */
  async focusToday() {
    await this.ready();
    return { ...(this._data.focus.days[today()] || {}) };
  },

  /** Seconds of focus per day for the last `n` days, oldest first. */
  async focusDays(n = 7) {
    await this.ready();
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = today(d);
      const day = this._data.focus.days[key] || {};
      out.push({ day: key, total: Object.values(day).reduce((a, b) => a + b, 0), spaces: { ...day } });
    }
    return out;
  },

  get session() {
    const s = this._data?.session;
    return s && s.endsAt > Date.now() ? { ...s } : null;
  },

  async startSession(minutes, spaceId = "") {
    await this.ready();
    minutes = Math.min(240, Math.max(1, Math.round(Number(minutes) || 25)));
    this._data.session = { endsAt: Date.now() + minutes * 60_000, minutes, spaceId };
    this._armSession();
    this._changed();
  },

  async stopSession() {
    await this.ready();
    this._data.session = null;
    clearTimeout(this._sessionTimer);
    this._changed();
  },

  _armSession() {
    clearTimeout(this._sessionTimer);
    const s = this._data.session;
    if (!s) {
      return;
    }
    this._sessionTimer = setTimeout(() => this._sessionDone(), Math.max(0, s.endsAt - Date.now()));
  },

  _sessionDone() {
    const s = this._data.session;
    this._data.session = null;
    this._changed();
    if (!s) {
      return;
    }
    const name = (s.spaceId && lazy.SkeinSpaces.getSpace(s.spaceId)?.name) || "";
    try {
      const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
      alert.init("skein-focus", "chrome://branding/content/icon64.png", "Focus session done", `${s.minutes} minutes${name ? ` in ${name}` : ""}. Take a short break.`);
      Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService).showAlert(alert);
    } catch (e) {}
    for (const win of lazy.BrowserWindowTracker.orderedWindows) {
      win.dispatchEvent(new win.CustomEvent("SkeinFocusSessionDone", { detail: { minutes: s.minutes } }));
    }
  },
};
