/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");

const $ = id => document.getElementById(id);
const win = window.browsingContext.topChromeWindow;
let spaceId = "";
let doneOpen = false;
let editing = null;
let dragId = null;
let secondTimer = 0;
let noteTimer = 0;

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
  if (secs > 0 && m < 1) {
    return "under a minute";
  }
  const h = Math.floor(m / 60);
  return h ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

function host(url) {
  try {
    return new URL(url).host || url;
  } catch (e) {
    return url;
  }
}

/* ------------------------------------------------------------- space */

function currentSpace() {
  return SkeinSpaces.activeSpace(win) || SkeinSpaces.spaces[0];
}

async function renderAll() {
  const space = currentSpace();
  const changed = space.id !== spaceId;
  spaceId = space.id;
  $("space-name").textContent = space.name;
  $("note").placeholder = `Anything for ${space.name}. Saved as you type.`;
  const tint = win.document.documentElement.style.getPropertyValue("--skein-space-tint");
  document.documentElement.style.setProperty("--space-color", tint || "AccentColor");
  const data = await SkeinNotes.get(spaceId);
  if (changed || document.activeElement !== $("note")) {
    if ($("note").value !== data.note) {
      $("note").value = data.note;
    }
  }
  renderTasks(data.tasks);
  renderFocus();
}

/* ------------------------------------------------------------- tasks */

function taskRow(task) {
  const check = el("input", {
    type: "checkbox",
    class: "check",
    checked: task.done,
    title: task.done ? "Mark as not done" : "Mark as done",
    onchange: () => SkeinNotes.updateTask(spaceId, task.id, { done: check.checked }),
  });
  check.setAttribute("aria-label", task.text);
  const text = el("span", { class: "text", textContent: task.text, title: "Double-click to edit" });
  text.addEventListener("dblclick", () => startEdit(task, text));
  const parts = [check, el("span", { class: "body" }, text, task.url ? el("a", { class: "url", href: task.url, textContent: host(task.url), title: task.url, onclick: e => openUrl(e, task.url) }) : "")];
  parts.push(
    el("button", {
      class: "icon remove",
      title: "Delete task",
      ariaLabel: `Delete "${task.text}"`,
      onclick: () => SkeinNotes.removeTask(spaceId, task.id),
    })
  );
  const li = el("li", { class: "task", draggable: true }, ...parts);
  li.dataset.id = task.id;
  li.toggleAttribute("done", task.done);
  li.addEventListener("dragstart", e => {
    dragId = task.id;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", task.text);
    li.setAttribute("dragging", "");
  });
  li.addEventListener("dragend", () => {
    dragId = null;
    li.removeAttribute("dragging");
    document.querySelectorAll("[drop-before]").forEach(n => n.removeAttribute("drop-before"));
  });
  li.addEventListener("dragover", e => {
    if (dragId && dragId !== task.id) {
      e.preventDefault();
      document.querySelectorAll("[drop-before]").forEach(n => n !== li && n.removeAttribute("drop-before"));
      li.setAttribute("drop-before", "");
    }
  });
  li.addEventListener("drop", e => {
    e.preventDefault();
    if (dragId) {
      SkeinNotes.moveTask(spaceId, dragId, task.id);
    }
  });
  return li;
}

function renderTasks(tasks) {
  if (editing) {
    return;
  }
  const open = tasks.filter(t => !t.done);
  const done = tasks.filter(t => t.done);
  $("tasks").replaceChildren(...open.map(taskRow));
  $("done").replaceChildren(...done.map(taskRow));
  $("tasks-count").textContent = open.length ? String(open.length) : "";
  $("done-group").hidden = !done.length;
  $("done-count").textContent = String(done.length);
  $("done").hidden = !doneOpen;
  $("done-toggle").setAttribute("aria-expanded", doneOpen);
  const page = currentPage();
  $("add-page").disabled = !page;
}

function startEdit(task, node) {
  editing = task.id;
  node.contentEditable = "plaintext-only";
  node.focus();
  document.getSelection().selectAllChildren(node);
  const finish = save => {
    node.removeEventListener("keydown", onKey);
    node.removeEventListener("blur", onBlur);
    node.contentEditable = "false";
    editing = null;
    if (save) {
      SkeinNotes.updateTask(spaceId, task.id, { text: node.textContent });
    } else {
      node.textContent = task.text;
      renderAll();
    }
  };
  const onKey = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  };
  const onBlur = () => finish(true);
  node.addEventListener("keydown", onKey);
  node.addEventListener("blur", onBlur);
}

function currentPage() {
  const browser = win.gBrowser.selectedBrowser;
  const url = browser.currentURI?.spec || "";
  if (!/^(https?|file):/.test(url)) {
    return null;
  }
  return { url, title: win.gBrowser.selectedTab.label || url };
}

function openUrl(event, url) {
  event.preventDefault();
  win.switchToTabHavingURI(url, true, { ignoreFragment: "whenComparingAndReplace" });
}

/** Lines of a pasted list, with Markdown bullets and checkboxes understood. */
function parseLines(text) {
  return text
    .split(/\r?\n/)
    .map(line => {
      const m = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
      return m ? { text: m[2].trim(), done: (m[1] || "").toLowerCase() === "x" } : { text: line.trim(), done: false };
    })
    .filter(l => l.text);
}

$("add-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("add-input");
  const text = input.value.trim();
  if (text) {
    input.value = "";
    await SkeinNotes.addTask(spaceId, text);
  }
});

$("add-input").addEventListener("paste", async event => {
  const text = event.clipboardData.getData("text/plain");
  if (!text.includes("\n")) {
    return;
  }
  event.preventDefault();
  for (const line of parseLines(text)) {
    const id = await SkeinNotes.addTask(spaceId, line.text);
    if (id && line.done) {
      await SkeinNotes.updateTask(spaceId, id, { done: true });
    }
  }
});

$("add-page").addEventListener("click", async () => {
  const page = currentPage();
  if (page) {
    await SkeinNotes.addTask(spaceId, page.title, page.url);
  }
});

$("done-toggle").addEventListener("click", () => {
  doneOpen = !doneOpen;
  $("done").hidden = !doneOpen;
  $("done-toggle").setAttribute("aria-expanded", doneOpen);
});

$("clear-done").addEventListener("click", () => SkeinNotes.clearDone(spaceId));

/* -------------------------------------------------------------- note */

$("note").addEventListener("input", () => {
  clearTimeout(noteTimer);
  const id = spaceId;
  const text = $("note").value;
  noteTimer = setTimeout(() => SkeinNotes.setNote(id, text), 250);
});

$("note").addEventListener("blur", () => {
  clearTimeout(noteTimer);
  SkeinNotes.setNote(spaceId, $("note").value);
});

$("note").addEventListener("keydown", event => {
  if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    const t = event.target;
    t.setRangeText("  ", t.selectionStart, t.selectionEnd, "end");
    t.dispatchEvent(new Event("input"));
  }
});

/* ------------------------------------------------------------- focus */

async function renderFocus() {
  const session = SkeinNotes.session;
  $("focus-idle").hidden = !!session;
  $("focus-running").hidden = !session;
  clearInterval(secondTimer);
  if (session) {
    const update = () => {
      const left = Math.max(0, session.endsAt - Date.now());
      const m = Math.floor(left / 60000);
      const s = Math.floor((left % 60000) / 1000);
      $("focus-left").textContent = `${m}:${String(s).padStart(2, "0")}`;
      $("focus-of").textContent = `of ${session.minutes} min`;
      const done = 1 - left / (session.minutes * 60000);
      $("focus-ring").style.setProperty("--progress", `${Math.round(done * 360)}deg`);
      if (!left) {
        clearInterval(secondTimer);
      }
    };
    update();
    secondTimer = setInterval(update, 1000);
  }
  const today = await SkeinNotes.focusToday();
  const here = today[spaceId] || 0;
  const total = Object.values(today).reduce((a, b) => a + b, 0);
  const name = currentSpace().name;
  $("focus-today").textContent = total
    ? here === total
      ? `Today: ${duration(here)} in ${name}`
      : `Today: ${duration(here)} in ${name}, ${duration(total)} in all spaces`
    : "No browsing time counted today yet.";
  const days = await SkeinNotes.focusDays(7);
  const max = Math.max(...days.map(d => d.total), 1);
  const fmt = new Intl.DateTimeFormat(undefined, { weekday: "narrow" });
  const long = new Intl.DateTimeFormat(undefined, { weekday: "long" });
  $("focus-week").replaceChildren(
    ...days.map(d => {
      const date = new Date(`${d.day}T12:00:00`);
      const mine = d.spaces[spaceId] || 0;
      const bar = el(
        "span",
        { class: "day", title: `${long.format(date)}: ${duration(mine)} in ${name}, ${duration(d.total)} in all` },
        el("span", { class: "bar" }, el("span", { class: "all" }), el("span", { class: "mine" })),
        el("span", { class: "label", textContent: fmt.format(date) })
      );
      bar.style.setProperty("--all", `${(d.total / max) * 100}%`);
      bar.style.setProperty("--mine", `${(mine / max) * 100}%`);
      return bar;
    })
  );
  $("focus-week").setAttribute("aria-label", `Browsing time over the last 7 days, ${duration(days.reduce((a, d) => a + d.total, 0))} in total`);
}

for (const button of document.querySelectorAll("#focus-idle [data-minutes]")) {
  button.addEventListener("click", () => SkeinNotes.startSession(Number(button.dataset.minutes), spaceId));
}
$("focus-stop").addEventListener("click", () => SkeinNotes.stopSession());

/* ----------------------------------------------------------- chrome */

$("close-button").addEventListener("click", () => win.SkeinNotesPanel?.toggle(false));

$("copy-button").addEventListener("click", async () => {
  const text = await SkeinNotes.markdown(spaceId, currentSpace().name);
  Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
  const b = $("copy-button");
  b.setAttribute("copied", "");
  b.title = "Copied";
  setTimeout(() => {
    b.removeAttribute("copied");
    b.title = "Copy tasks and note as Markdown";
  }, 1200);
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !editing) {
    event.preventDefault();
    win.SkeinNotesPanel?.toggle(false);
  }
});

const observer = { observe: () => renderAll() };
Services.obs.addObserver(observer, SkeinNotes.TOPIC_CHANGED);
Services.obs.addObserver(observer, "skein-spaces-changed");
win.addEventListener("SkeinSpaceChanged", renderAll);
const refreshAddPage = () => ($("add-page").disabled = !currentPage());
const progress = {
  onLocationChange: refreshAddPage,
  QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
};
win.gBrowser.tabContainer.addEventListener("TabSelect", refreshAddPage);
win.gBrowser.addProgressListener(progress);
window.addEventListener("unload", () => {
  Services.obs.removeObserver(observer, SkeinNotes.TOPIC_CHANGED);
  Services.obs.removeObserver(observer, "skein-spaces-changed");
  win.removeEventListener("SkeinSpaceChanged", renderAll);
  win.gBrowser.tabContainer.removeEventListener("TabSelect", refreshAddPage);
  win.gBrowser.removeProgressListener(progress);
  clearInterval(secondTimer);
  if (noteTimer) {
    clearTimeout(noteTimer);
    SkeinNotes.setNote(spaceId, $("note").value);
  }
});

window.SkeinNotesPage = { renderAll, focusInput: () => $("add-input").focus() };
renderAll();
