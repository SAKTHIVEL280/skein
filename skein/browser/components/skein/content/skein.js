/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { SkeinCustomization } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");
const { SkeinSpaces, colorValue } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
const { iconUrl } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinIcons.sys.mjs");
const { SkeinPrivacy, LEAK_TEST_URLS } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinPrivacy.sys.mjs");
const { ContextualIdentityService } = ChromeUtils.importESModule("resource://gre/modules/ContextualIdentityService.sys.mjs");

const $ = id => document.getElementById(id);
const browserWindow = () => window.browsingContext.topChromeWindow;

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

const STATE_TEXT = {
  starting: ["Starting", "Skein is reading the customization folder."],
  ok: ["Applied", "Your skills are applied."],
  empty: ["No skills", "No skills are enabled. The browser has its stock look."],
  rejected: ["Rejected", "The latest edit was not applied. The previous look is still in place."],
  "integrity-failed": ["Rolled back", "The latest edit hid or covered part of the security interface, so Skein undid it."],
  "safe-mode": ["Safe mode", "All skills are off."],
};

function renderStatus() {
  const status = SkeinCustomization.status;
  const [label, text] = STATE_TEXT[status.state] || [status.state, ""];
  $("status-badge").textContent = label;
  $("status-badge").dataset.state = status.state;
  const when = status.time ? ` Checked ${new Date(status.time).toLocaleTimeString()}.` : "";
  $("status-text").textContent = text + when;

  const problems = [];
  for (const e of status.errors || []) {
    problems.push(el("li", {}, el("code", {}, `${e.file || "folder"}${e.line ? `:${e.line}` : ""}`), ` ${e.message}`));
  }
  for (const i of status.integrity || []) {
    problems.push(el("li", {}, el("code", {}, i.selector || "window"), ` ${i.problem}`));
  }
  $("status-problems").replaceChildren(...problems);
  $("status-warnings").replaceChildren(...(status.warnings || []).map(w => el("li", {}, el("code", {}, w.file), ` ${w.message}`)));
  $("safe-mode-toggle").checked = Services.prefs.getBoolPref("skein.safeMode", false);
  $("preview-toggle").checked = Services.prefs.getBoolPref("skein.agent.preview", false);
  $("custom-dir").textContent = SkeinCustomization.dir;
  $("agent-command").textContent = `cd "${SkeinCustomization.dir}" && claude`;
}

const openSkills = new Set();

function formatSize(n) {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function reveal(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  file.reveal();
}

function skillState(skill) {
  if (skill.errors.length) {
    return ["rejected", "Error"];
  }
  if (skill.enabled) {
    return ["ok", "On"];
  }
  if (skill.wanted) {
    return ["safe-mode", "Waiting"];
  }
  return ["off", "Off"];
}

async function renderSkills() {
  const skills = await SkeinCustomization.listSkills();
  $("skills-empty").hidden = !!skills.length;
  $("skills-count").textContent = skills.length ? `${skills.filter(s => s.enabled).length} of ${skills.length} on` : "";
  $("skills-list").replaceChildren(
    ...skills.map(skill => {
      const [state, stateText] = skillState(skill);
      const toggle = el("input", {
        type: "checkbox",
        class: "switch",
        role: "switch",
        checked: skill.wanted,
        title: skill.wanted ? "Turn off" : "Turn on",
        ariaLabel: `${skill.name} enabled`,
        onchange: () => SkeinCustomization.setSkillEnabled(skill.id, toggle.checked),
      });
      const issues = [...skill.errors.map(i => ["error", i]), ...skill.warnings.map(i => ["warning", i])];
      const details = el(
        "details",
        {
          class: "skill-details",
          open: openSkills.has(skill.id),
          ontoggle: () => (details.open ? openSkills.add(skill.id) : openSkills.delete(skill.id)),
        },
        el(
          "summary",
          {},
          el(
            "span",
            { class: "skill-head" },
            el("span", { class: "skill-name" }, skill.name, skill.version ? el("span", { class: "skill-version" }, skill.version) : ""),
            el("span", { class: "sub" }, skill.description || skill.id)
          ),
          issues.length ? el("span", { class: "badge" }, `${issues.length} ${issues.length === 1 ? "issue" : "issues"}`) : "",
          el("span", { class: "badge skill-state" }, stateText)
        ),
        el(
          "div",
          { class: "skill-body" },
          skill.touches.length ? el("div", { class: "chips" }, ...skill.touches.map(t => el("span", { class: "chip" }, t))) : "",
          issues.length
            ? el(
                "ul",
                { class: "issues" },
                ...issues.map(([kind, i]) => el("li", { class: kind }, el("code", {}, (i.file.slice(`skills/${skill.id}/`.length) || skill.id) + (i.line ? `:${i.line}` : "")), " ", i.message))
              )
            : "",
          el(
            "ul",
            { class: "files" },
            ...skill.files.map(f => el("li", {}, el("code", {}, f.rel), el("span", { class: "sub" }, formatSize(f.size))))
          ),
          el(
            "div",
            { class: "row" },
            el("button", { onclick: () => reveal(skill.path) }, "Open folder"),
            el("button", { onclick: () => copy(skill.path) }, "Copy path"),
            el("span", { class: "grow" }),
            el("button", {
              class: "danger",
              onclick: async event => {
                const b = event.currentTarget;
                if (b.dataset.confirm !== "1") {
                  b.dataset.confirm = "1";
                  b.textContent = "Click again to remove";
                  setTimeout(() => {
                    b.dataset.confirm = "";
                    b.textContent = "Remove";
                  }, 3000);
                  return;
                }
                openSkills.delete(skill.id);
                await SkeinCustomization.removeSkill(skill.id);
              },
            }, "Remove")
          )
        )
      );
      details.querySelector(".skill-state").dataset.state = state;
      return el("li", { class: "skill" }, toggle, details);
    })
  );
}

function diffLines(a, b) {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [...a.map(t => ["del", t]), ...b.map(t => ["add", t])];
  }
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(["same", a[i]]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push(["del", a[i++]]);
    } else {
      out.push(["add", b[j++]]);
    }
  }
  while (i < n) {
    out.push(["del", a[i++]]);
  }
  while (j < m) {
    out.push(["add", b[j++]]);
  }
  return out;
}

async function showDiff(snapshot, older) {
  const now = await SkeinCustomization.readSnapshot(snapshot.id);
  const before = older ? await SkeinCustomization.readSnapshot(older.id) : { files: {}, assets: {} };
  const nodes = [];
  const paths = [...new Set([...Object.keys(before.files), ...Object.keys(now.files)])].sort();
  for (const path of paths) {
    const a = before.files[path];
    const b = now.files[path];
    if (a === b) {
      continue;
    }
    nodes.push(el("span", { class: "file" }, `${path}${a === undefined ? " (new)" : b === undefined ? " (removed)" : ""}`));
    for (const [kind, text] of diffLines(a === undefined ? [] : a.split("\n"), b === undefined ? [] : b.split("\n"))) {
      if (kind !== "same") {
        nodes.push(el("span", { class: kind }, `${kind === "add" ? "+" : "-"} ${text}`));
      }
    }
  }
  const assetPaths = [...new Set([...Object.keys(before.assets || {}), ...Object.keys(now.assets || {})])].sort();
  for (const path of assetPaths) {
    if ((before.assets || {})[path] !== (now.assets || {})[path]) {
      nodes.push(el("span", { class: "file" }, `${path} (binary asset changed)`));
    }
  }
  if (!nodes.length) {
    nodes.push("No differences.");
  }
  $("diff-title").textContent = `Changes in ${new Date(snapshot.time).toLocaleString()}${older ? "" : " (first snapshot)"}`;
  $("diff-body").replaceChildren(...nodes);
  $("diff-view").hidden = false;
}

async function renderHistory() {
  const snapshots = await SkeinCustomization.listSnapshots();
  $("history-empty").hidden = !!snapshots.length;
  $("rollback-button").disabled = !snapshots.some(s => !s.current);
  $("history-list").replaceChildren(
    ...snapshots.map((snapshot, index) =>
      el(
        "li",
        {},
        el(
          "span",
          { class: "grow" },
          `${new Date(snapshot.time).toLocaleString()}${snapshot.current ? " (current)" : ""}`,
          snapshot.sessionStart ? el("span", { class: "chip restore-point" }, "Before an agent session") : "",
          el("span", { class: "sub" }, `${snapshot.enabled.length ? `Skills: ${snapshot.enabled.join(", ")}` : "No skills enabled"}${snapshot.grouped > 1 ? ` · ${snapshot.grouped} quick changes in one` : ""}`)
        ),
        el("button", { onclick: () => showDiff(snapshot, snapshots[index + 1]) }, "Show changes"),
        el("button", { disabled: snapshot.current, onclick: () => SkeinCustomization.rollback(snapshot.id) }, "Restore")
      )
    )
  );
}

/* ------------------------------------------------------------ spaces */

const openSpaces = new Set();
let dragSpace = null;

function spaceIconNode(space) {
  const icon = el("span", { class: "space-icon", ariaHidden: "true" });
  icon.style.setProperty("--space-color", colorValue(space.color));
  const url = space.icon && iconUrl(space.icon);
  if (url) {
    icon.style.backgroundImage = `url("${url}")`;
  } else {
    icon.classList.add("dot");
  }
  return icon;
}

function containerLabel(id) {
  return id ? ContextualIdentityService.getUserContextLabel(id) : "Default (no container)";
}

function keptRow(win, tab, space) {
  const essential = SkeinSpaces.isEssential(tab);
  const others = SkeinSpaces.spaces.filter(s => s.id !== space.id);
  const pick = (label, move) =>
    el(
      "select",
      {
        class: "kept-action",
        ariaLabel: `${label} ${tab.label}`,
        disabled: !others.length,
        onchange: event => {
          const target = event.target.value;
          event.target.value = "";
          if (target) {
            SkeinSpaces.copyKeptToSpace(win, tab, target, { move });
            scheduleSpaces();
          }
        },
      },
      el("option", { value: "" }, label),
      ...others.map(o => el("option", { value: o.id }, o.name))
    );
  const favicon = el("img", { class: "kept-icon", alt: "", src: tab.getAttribute("image") || "chrome://global/skin/icons/defaultFavicon.svg" });
  return el(
    "li",
    {},
    favicon,
    el("span", { class: "grow kept-title" }, tab.label),
    el("span", { class: "chip" }, essential ? "Essential" : "Pin"),
    pick("Copy to…", false),
    pick("Move to…", true)
  );
}

function renderSpaces() {
  const win = browserWindow();
  const identities = ContextualIdentityService.getPublicIdentities();
  const total = SkeinSpaces.spaces.length;
  $("spaces-list").replaceChildren(
    ...SkeinSpaces.spaces.map((space, index) => {
      const kept = SkeinSpaces.keptTabs(win, space.id);
      const essentials = kept.filter(t => SkeinSpaces.isEssential(t)).length;
      const pins = kept.length - essentials;
      const name = el("input", {
        type: "text",
        class: "space-name",
        value: space.name,
        maxLength: 64,
        ariaLabel: "Space name",
        onchange: () => SkeinSpaces.updateSpace(space.id, { name: name.value }),
      });
      const container = el(
        "select",
        { ariaLabel: `Container for new tabs in ${space.name}`, onchange: () => SkeinSpaces.updateSpace(space.id, { containerId: Number(container.value) }) },
        el("option", { value: "0", selected: !space.containerId }, "Default (no container)"),
        ...identities.map(i => el("option", { value: String(i.userContextId), selected: i.userContextId === space.containerId }, ContextualIdentityService.getUserContextLabel(i.userContextId)))
      );
      const iconButton = el("button", { class: "space-icon-button", title: "Change icon, colour and theme", ariaLabel: `Edit ${space.name}`, onclick: () => SkeinSpaces.openEditor(win, space.id) }, spaceIconNode(space));
      const del = el("button", {
        class: "danger",
        disabled: total <= 1,
        onclick: event => {
          const b = event.currentTarget;
          if (b.dataset.confirm !== "1") {
            b.dataset.confirm = "1";
            b.textContent = "Click again to delete";
            setTimeout(() => {
              b.dataset.confirm = "";
              b.textContent = "Delete";
            }, 3000);
            return;
          }
          SkeinSpaces.deleteSpace(space.id);
        },
      }, "Delete");
      const details = el(
        "details",
        { class: "kept", open: openSpaces.has(space.id), ontoggle: () => (details.open ? openSpaces.add(space.id) : openSpaces.delete(space.id)) },
        el("summary", {}, kept.length ? `Essentials and pins (${kept.length})` : "No Essentials or pins yet"),
        kept.length ? el("ul", { class: "kept-list" }, ...kept.map(t => keptRow(win, t, space))) : el("p", { class: "sub" }, "Right-click a tab and choose Add to Essentials or Pin Tab.")
      );
      const handle = el("span", { class: "drag-handle", title: "Drag to reorder", ariaHidden: "true" });
      const up = el("button", { class: "icon-button up", ariaLabel: `Move ${space.name} up`, title: "Move up", disabled: index === 0, onclick: () => SkeinSpaces.moveSpace(space.id, index - 1) });
      const down = el("button", { class: "icon-button down", ariaLabel: `Move ${space.name} down`, title: "Move down", disabled: index === total - 1, onclick: () => SkeinSpaces.moveSpace(space.id, index + 1) });
      const li = el(
        "li",
        { class: "space-card", draggable: true },
        el(
          "div",
          { class: "space-row" },
          handle,
          iconButton,
          el(
            "div",
            { class: "grow space-main" },
            name,
            el("span", { class: "sub" }, `${essentials} ${essentials === 1 ? "Essential" : "Essentials"} · ${pins} ${pins === 1 ? "pin" : "pins"} · ${index < 9 ? `Ctrl+Alt+${index + 1}` : ""}`)
          ),
          el("label", { class: "space-container" }, el("span", { class: "sub" }, "Container"), container),
          el("div", { class: "space-buttons" }, up, down, el("button", { onclick: () => SkeinSpaces.openEditor(win, space.id) }, "Edit…"), del)
        ),
        details
      );
      li.style.setProperty("--space-color", colorValue(space.color));
      li.dataset.id = space.id;
      li.addEventListener("dragstart", event => {
        if (event.target.closest("input, select, button, details")) {
          event.preventDefault();
          return;
        }
        dragSpace = space.id;
        li.classList.add("dragging");
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/x-skein-space", space.id);
      });
      li.addEventListener("dragend", () => {
        dragSpace = null;
        for (const node of $("spaces-list").children) {
          node.classList.remove("dragging", "drop-before", "drop-after");
        }
      });
      li.addEventListener("dragover", event => {
        if (!dragSpace || dragSpace === space.id) {
          return;
        }
        event.preventDefault();
        const r = li.getBoundingClientRect();
        const after = event.clientY > r.top + r.height / 2;
        li.classList.toggle("drop-after", after);
        li.classList.toggle("drop-before", !after);
      });
      li.addEventListener("dragleave", () => li.classList.remove("drop-before", "drop-after"));
      li.addEventListener("drop", event => {
        if (!dragSpace) {
          return;
        }
        event.preventDefault();
        const after = li.classList.contains("drop-after");
        const from = SkeinSpaces.spaces.findIndex(s => s.id === dragSpace);
        let to = index + (after ? 1 : 0);
        if (from < to) {
          to--;
        }
        SkeinSpaces.moveSpace(dragSpace, to);
      });
      return li;
    })
  );
}

let spacesTimer = 0;
function scheduleSpaces() {
  clearTimeout(spacesTimer);
  spacesTimer = setTimeout(renderSpaces, 150);
}

function renderPrivacy() {
  const proxy = SkeinPrivacy.proxy;
  const tor = SkeinPrivacy.findTorBrowser();
  $("privacy-state").textContent = proxy
    ? `Privacy windows route everything through ${proxy.host}:${proxy.port}.`
    : tor
      ? "No proxy set: the Privacy switch opens Tor Browser."
      : "No proxy set and Tor Browser was not found: the Privacy switch opens the Tor Browser download page.";
  $("privacy-open-button").textContent = proxy ? "Open Privacy window" : "Open Tor Browser";
  if (document.activeElement !== $("proxy-host") && document.activeElement !== $("proxy-port")) {
    $("proxy-host").value = proxy?.host || "";
    $("proxy-port").value = proxy?.port || "";
  }
  $("tor-path").textContent = tor ? tor.path : "not found";
}

function showView() {
  const wanted = (location.hash || "#spaces").slice(1);
  const view = ["spaces", "customize", "agent", "privacy"].includes(wanted) ? wanted : wanted === "history" || wanted === "skills" ? "customize" : "spaces";
  for (const node of document.querySelectorAll(".view")) {
    node.hidden = !(node.dataset.view === view || node.dataset.view === `${view}-2`);
  }
  for (const link of document.querySelectorAll(".sidenav a")) {
    link.toggleAttribute("aria-current", link.dataset.view === view);
    if (link.dataset.view === view) {
      link.setAttribute("aria-current", "page");
    }
  }
}
window.addEventListener("hashchange", showView);

function renderAll() {
  renderStatus();
  $("nav-status").dataset.state = SkeinCustomization.status.state;
  renderSkills();
  renderHistory();
  renderSpaces();
  renderPrivacy();
}

function copy(text) {
  Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
}

$("rollback-button").addEventListener("click", () => SkeinCustomization.rollbackToPrevious());
$("disable-all-button").addEventListener("click", () => SkeinCustomization.disableAll());
$("safe-mode-toggle").addEventListener("change", event => Services.prefs.setBoolPref("skein.safeMode", event.target.checked));
$("preview-toggle").addEventListener("change", event => Services.prefs.setBoolPref("skein.agent.preview", event.target.checked));
$("copy-dir-button").addEventListener("click", () => copy(SkeinCustomization.dir));
$("copy-command-button").addEventListener("click", () => copy($("agent-command").textContent));
$("open-dir-button").addEventListener("click", () => {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(SkeinCustomization.dir);
  file.reveal();
});
$("regen-docs-button").addEventListener("click", async () => {
  await SkeinCustomization.writeAgentDocs();
  $("regen-docs-result").textContent = "SKILL.md written.";
});
$("write-permissions-button").addEventListener("click", async () => {
  const path = await SkeinCustomization.writeAgentPermissions();
  $("write-permissions-result").textContent = `Written to ${path}. Check that your agent honours it by asking it to read a denied file.`;
});
$("new-space-editor").addEventListener("click", () => SkeinSpaces.openEditor(browserWindow(), null));
$("new-space-form").addEventListener("submit", event => {
  event.preventDefault();
  SkeinSpaces.createSpace($("new-space-name").value);
  $("new-space-name").value = "";
});
$("proxy-form").addEventListener("submit", event => {
  event.preventDefault();
  SkeinPrivacy.setProxy($("proxy-host").value, $("proxy-port").value);
  renderPrivacy();
});
$("proxy-clear-button").addEventListener("click", () => {
  SkeinPrivacy.setProxy("", 0);
  renderPrivacy();
});
$("privacy-open-button").addEventListener("click", () => SkeinPrivacy.openPrivacy(browserWindow()));
$("privacy-test-button").addEventListener("click", () => SkeinPrivacy.openPrivacy(browserWindow(), LEAK_TEST_URLS));
$("replay-tour").addEventListener("click", () => browserWindow()?.SkeinWelcome?.open());

const observer = () => renderAll();
const keptObserver = () => scheduleSpaces();
browserWindow()?.addEventListener("SkeinPinsChanged", keptObserver);
browserWindow()?.addEventListener("SkeinSpaceChanged", keptObserver);
Services.obs.addObserver(observer, "skein-customization-changed");
Services.obs.addObserver(observer, "skein-spaces-changed");
window.addEventListener("unload", () => {
  browserWindow()?.removeEventListener("SkeinPinsChanged", keptObserver);
  browserWindow()?.removeEventListener("SkeinSpaceChanged", keptObserver);
  Services.obs.removeObserver(observer, "skein-customization-changed");
  Services.obs.removeObserver(observer, "skein-spaces-changed");
});

showView();
renderAll();

// Same accent as the rest of Skein: the active space's color.
{
  const tint = browserWindow()?.document.documentElement.style.getPropertyValue("--skein-space-tint").trim();
  if (tint) {
    document.documentElement.style.setProperty("--color-accent-primary", tint);
    document.documentElement.style.setProperty("--focus-outline-color", tint);
  }
}
