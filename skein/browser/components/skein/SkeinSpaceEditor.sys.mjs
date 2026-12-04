/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The space editor: one sheet over the page card to create a space or change
 * one. Name, icon (searchable Lucide set), colour (palette or any custom
 * colour), how the space paints the window (style, intensity, second colour,
 * grain) and the container its new tabs open in, including making a new
 * container on the spot. A live preview shows the result before saving.
 */

import { ICONS, ICON_BASE, ICON_CATEGORIES, iconId } from "moz-src:///browser/components/skein/SkeinIcons.sys.mjs";
import { SkeinSpaces, SPACE_PALETTE, THEME_STYLES, colorValue, spaceColor, spaceTheme } from "moz-src:///browser/components/skein/SkeinSpaces.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "resource://gre/modules/ContextualIdentityService.sys.mjs",
});

const NS = "http://www.w3.org/1999/xhtml";
const STYLE_LABELS = { soft: "Soft", vivid: "Vivid", solid: "Solid", mono: "Mono" };
const STYLE_HINTS = {
  soft: "Two soft pools of colour across the frame",
  vivid: "Stronger colour, tinted frame",
  solid: "One flat colour",
  mono: "Neutral frame; only the accent follows the space",
};
const CONTAINER_COLORS = {
  blue: "#37adff",
  turquoise: "#00c79a",
  green: "#51cd00",
  yellow: "#ffcb00",
  orange: "#ff9f00",
  red: "#ff613d",
  pink: "#ff4bda",
  purple: "#af51f5",
};
/** Firefox's own icons resolve to resource://usercontext-content/, Skein's
 * ("skein-<id>") to the Skein icon set. */
const containerIconURL = icon => lazy.ContextualIdentityService.getContainerIconURL(icon) || "resource://usercontext-content/circle.svg";
const CONTAINER_ICONS = ["fingerprint", "briefcase", "dollar", "cart", "vacation", "gift", "food", "fruit", "pet", "tree", "chill", "circle", "fence"];

export const SkeinSpaceEditor = {
  /** Open the editor for space `id`, or for a new space when `id` is null. */
  open(win, id) {
    const doc = win.document;
    this.close(win, { restoreFocus: false });
    const space = id ? SkeinSpaces.getSpace(id) : null;
    const cycle = ["blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple"];
    const draft = {
      name: space?.name || "",
      icon: space?.icon || "",
      color: space?.color || cycle[SkeinSpaces.spaces.length % cycle.length],
      containerId: space?.containerId || 0,
      theme: spaceTheme(space?.theme),
    };
    const h = (tag, cls, props = {}) => {
      const node = doc.createElementNS(NS, tag);
      if (cls) {
        node.className = cls;
      }
      for (const [k, v] of Object.entries(props)) {
        if (k === "text") {
          node.textContent = v;
        } else if (k.startsWith("on")) {
          node.addEventListener(k.slice(2), v);
        } else if (k.startsWith("aria-")) {
          node.setAttribute(k, String(v));
        } else if (v !== undefined && v !== false) {
          node.setAttribute(k, v === true ? "" : v);
        }
      }
      return node;
    };

    const overlay = h("div", "", { id: "skein-space-editor" });
    const sheet = h("div", "skein-se-sheet", { role: "dialog", "aria-modal": "true", "aria-labelledby": "skein-se-title" });
    overlay.append(sheet);

    // Header
    const title = h("h1", "", { id: "skein-se-title", text: space ? "Edit space" : "New space" });
    const close = h("button", "skein-sc-close", { type: "button", "aria-label": "Close", title: "Close (Esc)", onclick: () => this.close(win) });
    sheet.append(h("div", "skein-se-head"), h("div", "skein-se-body"), h("div", "skein-se-foot"));
    const [head, body, foot] = sheet.children;
    head.append(title, close);

    // Preview: the frame paint, the icon and the name, as the sidebar shows them.
    const preview = h("div", "skein-se-preview skein-theme-scope", { "aria-hidden": "true" });
    const pvIcon = h("span", "skein-se-preview-icon");
    const pvName = h("span", "skein-se-preview-name");
    const pvTabs = h("span", "skein-se-preview-tabs");
    for (let i = 0; i < 3; i++) {
      pvTabs.append(h("span", i === 0 ? "selected" : ""));
    }
    const pvCard = h("span", "skein-se-preview-card");
    const pvSide = h("span", "skein-se-preview-side");
    pvSide.append(h("span", "skein-se-preview-header"), pvTabs);
    pvSide.firstChild.append(pvIcon, pvName);
    // Resolves the derived second colour (a custom property alone does not).
    const probe = h("span", "skein-se-probe");
    probe.style.cssText = "display: none; color: var(--skein-tint-2)";
    preview.append(pvSide, pvCard, probe);
    const left = h("div", "skein-se-col");
    const right = h("div", "skein-se-col");
    body.append(left, right);
    left.append(preview);

    // Name
    const name = h("input", "skein-se-name", { type: "text", maxlength: "64", placeholder: "Space name", "aria-label": "Space name", value: draft.name });
    name.addEventListener("input", () => {
      draft.name = name.value;
      sync();
    });
    left.append(section("Name", name));

    // Icon: one category at a time in a grid that never scrolls; search
    // looks through every category and shows the first page of matches.
    const PAGE = 45;
    const search = h("input", "skein-se-search", { type: "search", placeholder: `Search ${ICONS.length} icons`, "aria-label": "Search icons" });
    const none = h("button", "skein-se-chip", { type: "button", text: "No icon", onclick: () => setIcon("") });
    const tabs = h("div", "skein-se-icon-tabs", { role: "tablist", "aria-label": "Icon categories" });
    const grid = h("div", "skein-se-icons", { role: "listbox", "aria-label": "Icons" });
    const more = h("p", "skein-se-icons-more");
    const iconButtons = new Map();
    const tabButtons = new Map();
    let category = (draft.icon && ICONS.find(i => i[0] === draft.icon)?.[1]) || ICON_CATEGORIES[0];
    for (const cat of ICON_CATEGORIES) {
      const t = h("button", "skein-se-icon-tab", { type: "button", role: "tab", text: cat, onclick: () => ((category = cat), (search.value = ""), filterIcons()) });
      tabButtons.set(cat, t);
      tabs.append(t);
    }
    for (const [id, cat, words] of ICONS) {
      const b = h("button", "skein-se-icon", {
        type: "button",
        role: "option",
        title: id.replace(/-/g, " "),
        "aria-label": id.replace(/-/g, " "),
        "data-words": `${id.replace(/-/g, " ")} ${words} ${cat}`.toLowerCase(),
        "data-category": cat,
        onclick: () => setIcon(id),
      });
      b.style.backgroundImage = `url("${ICON_BASE}${id}.svg")`;
      iconButtons.set(id, b);
      grid.append(b);
    }
    const filterIcons = () => {
      const q = search.value.trim().toLowerCase();
      let shown = 0;
      let matches = 0;
      for (const b of iconButtons.values()) {
        const hit = q ? q.split(/\s+/).every(w => b.dataset.words.includes(w)) : b.dataset.category === category;
        matches += hit ? 1 : 0;
        b.hidden = !hit || shown >= PAGE;
        shown += b.hidden ? 0 : 1;
      }
      for (const [cat, t] of tabButtons) {
        t.setAttribute("aria-selected", !q && cat === category);
      }
      more.textContent = q ? (matches > PAGE ? `${matches - PAGE} more: refine the search` : matches ? "" : "No icon matches") : "";
    };
    search.addEventListener("input", filterIcons);
    filterIcons();
    const iconRow = h("div", "skein-se-row");
    iconRow.append(search, none);
    const iconSection = section("Icon", iconRow, tabs, grid, more);
    const setIcon = id => {
      draft.icon = iconId(id);
      sync();
    };

    // Colour
    const swatches = h("div", "skein-se-swatches", { role: "radiogroup", "aria-label": "Colour" });
    const swatchButtons = new Map();
    for (const [key, hex] of Object.entries(SPACE_PALETTE)) {
      const b = h("button", "skein-se-swatch", { type: "button", role: "radio", title: key[0].toUpperCase() + key.slice(1), "aria-label": key, onclick: () => setColor(key) });
      b.style.setProperty("--swatch", hex);
      swatchButtons.set(key, b);
      swatches.append(b);
    }
    const custom = h("label", "skein-se-swatch skein-se-custom", { title: "Custom colour" });
    const picker = h("input", "", { type: "color", "aria-label": "Custom colour" });
    picker.addEventListener("input", () => setColor(picker.value));
    custom.append(picker);
    swatches.append(custom);
    left.append(section("Colour", swatches));
    const setColor = c => {
      draft.color = spaceColor(c) || draft.color;
      sync();
    };

    // Theme
    const styles = h("div", "skein-se-segmented", { role: "radiogroup", "aria-label": "Theme style" });
    const styleButtons = new Map();
    for (const style of THEME_STYLES) {
      const b = h("button", "", { type: "button", role: "radio", title: STYLE_HINTS[style], text: STYLE_LABELS[style], onclick: () => setTheme({ style }) });
      styleButtons.set(style, b);
      styles.append(b);
    }
    const amount = h("input", "skein-se-range", { type: "range", min: "0", max: "100", step: "5", "aria-label": "Intensity" });
    amount.addEventListener("input", () => setTheme({ amount: Number(amount.value) }));
    const grain = h("input", "", { type: "checkbox", "aria-label": "Grain" });
    grain.addEventListener("change", () => setTheme({ grain: grain.checked }));
    const second = h("input", "", { type: "color", "aria-label": "Second colour" });
    second.addEventListener("input", () => setTheme({ color2: second.value }));
    const autoSecond = h("button", "skein-se-chip", { type: "button", text: "Auto", title: "Derive the second colour from the first", onclick: () => setTheme({ color2: "" }) });
    const themeGrid = h("div", "skein-se-theme");
    const labelled = (text, ...nodes) => {
      const row = h("label", "skein-se-field");
      row.append(h("span", "", { text }), ...nodes);
      return row;
    };
    const secondBox = h("span", "skein-se-second");
    secondBox.append(second, autoSecond);
    themeGrid.append(styles, labelled("Intensity", amount), labelled("Second colour", secondBox), labelled("Grain", grain));
    left.append(section("Theme", themeGrid));
    right.append(iconSection);
    const setTheme = patch => {
      draft.theme = spaceTheme({ ...draft.theme, ...patch });
      sync();
    };

    // Container
    const containers = h("div", "skein-se-containers", { role: "radiogroup", "aria-label": "Container for new tabs" });
    const newContainer = h("div", "skein-se-new-container");
    newContainer.hidden = true;
    const ncName = h("input", "", { type: "text", maxlength: "48", placeholder: "Container name", "aria-label": "Container name" });
    const ncColors = h("div", "skein-se-nc-colors", { role: "radiogroup", "aria-label": "Container colour" });
    const ncIcons = h("div", "skein-se-nc-icons", { role: "radiogroup", "aria-label": "Container icon" });
    const nc = { color: "blue", icon: "fingerprint" };
    for (const [key, hex] of Object.entries(CONTAINER_COLORS)) {
      const b = h("button", "skein-se-swatch small", { type: "button", role: "radio", title: key, "aria-label": key, onclick: () => ((nc.color = key), renderNc()) });
      b.style.setProperty("--swatch", hex);
      b.dataset.key = key;
      ncColors.append(b);
    }
    const ncIconButton = (key, label) => {
      const b = h("button", "skein-se-icon small", { type: "button", role: "radio", title: label, "aria-label": label, onclick: () => ((nc.icon = key), renderNc()) });
      b.style.backgroundImage = `url("${containerIconURL(key)}")`;
      b.dataset.key = key;
      return b;
    };
    for (const icon of CONTAINER_ICONS) {
      ncIcons.append(ncIconButton(icon, icon));
    }
    // Every Skein icon is a container icon too (patch 0007): search them.
    const NC_PAGE = 24;
    const ncSearch = h("input", "skein-se-search", { type: "search", placeholder: `Search ${ICONS.length} more icons`, "aria-label": "Search more container icons" });
    const ncMore = h("div", "skein-se-nc-icons more", { role: "radiogroup", "aria-label": "More container icons" });
    const ncMoreNote = h("p", "skein-se-icons-more");
    ncSearch.addEventListener("input", () => renderNc());
    const ncCreate = h("button", "skein-se-primary", {
      type: "button",
      text: "Create container",
      onclick: () => {
        const label = ncName.value.trim();
        if (!label) {
          ncName.focus();
          return;
        }
        const identity = lazy.ContextualIdentityService.create(label, nc.icon, nc.color);
        if (identity?.userContextId) {
          draft.containerId = identity.userContextId;
        }
        ncName.value = "";
        ncSearch.value = "";
        newContainer.hidden = true;
        renderContainers();
        sync();
      },
    });
    const ncCancel = h("button", "skein-se-secondary", { type: "button", text: "Cancel", onclick: () => ((newContainer.hidden = true), renderContainers()) });
    const ncButtons = h("div", "skein-se-row end");
    ncButtons.append(ncCancel, ncCreate);
    newContainer.append(ncName, ncColors, ncIcons, ncSearch, ncMore, ncMoreNote, ncButtons);
    const renderNc = () => {
      for (const b of ncColors.children) {
        b.setAttribute("aria-checked", b.dataset.key === nc.color);
      }
      const q = ncSearch.value.trim().toLowerCase();
      const words = q.split(/\s+/);
      const found = q ? ICONS.filter(([id, cat, w]) => words.every(x => `${id.replace(/-/g, " ")} ${w} ${cat}`.toLowerCase().includes(x))) : [];
      const shown = found.slice(0, NC_PAGE).map(([id]) => id);
      // A chosen Skein icon stays in view after the search is cleared.
      if (nc.icon.startsWith("skein-") && !shown.includes(nc.icon.slice(6))) {
        shown.unshift(nc.icon.slice(6));
      }
      ncMore.replaceChildren(...shown.map(id => ncIconButton(`skein-${id}`, id.replace(/-/g, " "))));
      ncMore.hidden = !shown.length;
      ncMoreNote.textContent = q && !found.length ? "No icon matches" : found.length > NC_PAGE ? `${found.length - NC_PAGE} more: refine the search` : "";
      for (const b of [...ncIcons.children, ...ncMore.children]) {
        b.setAttribute("aria-checked", b.dataset.key === nc.icon);
        b.style.color = CONTAINER_COLORS[nc.color];
      }
    };
    const renderContainers = () => {
      const chip = (label, userContextId, color, icon) => {
        const b = h("button", "skein-se-chip container", { type: "button", role: "radio", "aria-checked": draft.containerId === userContextId, onclick: () => ((draft.containerId = userContextId), renderContainers()) });
        if (icon) {
          const dot = h("span", "skein-se-chip-icon");
          dot.style.backgroundImage = `url("${containerIconURL(icon)}")`;
          dot.style.color = CONTAINER_COLORS[color] || "currentColor";
          b.append(dot);
        }
        b.append(doc.createTextNode(label));
        return b;
      };
      const chips = [chip("Default (no container)", 0)];
      for (const identity of lazy.ContextualIdentityService.getPublicIdentities()) {
        chips.push(chip(lazy.ContextualIdentityService.getUserContextLabel(identity.userContextId), identity.userContextId, identity.color, identity.icon));
      }
      const add = h("button", "skein-se-chip add", {
        type: "button",
        text: "New container",
        onclick: () => {
          newContainer.hidden = false;
          renderNc();
          ncName.focus();
        },
      });
      containers.replaceChildren(...chips, add);
    };
    renderContainers();
    const containerHint = h("p", "skein-se-hint", { text: "New tabs in this space open in this container, with its own sign-ins and cookies. Essentials and pins stay with the space." });
    right.append(section("Container", containerHint, containers, newContainer));

    // Footer
    if (space) {
      const del = h("button", "skein-se-danger", {
        type: "button",
        text: "Delete space",
        disabled: SkeinSpaces.spaces.length <= 1,
        onclick: () => {
          if (del.dataset.confirm) {
            SkeinSpaces.deleteSpace(space.id);
            this.close(win);
          } else {
            del.dataset.confirm = "1";
            del.textContent = "Click again to delete";
          }
        },
      });
      foot.append(del);
    }
    foot.append(h("span", "skein-se-spacer"));
    const cancel = h("button", "skein-se-secondary", { type: "button", text: "Cancel", onclick: () => this.close(win) });
    const save = h("button", "skein-se-primary", { type: "submit", text: space ? "Save" : "Create space", onclick: () => submit() });
    foot.append(cancel, save);

    const submit = () => {
      const label = draft.name.trim();
      if (!label) {
        name.focus();
        name.setAttribute("aria-invalid", "true");
        return;
      }
      const values = { color: draft.color, containerId: draft.containerId, icon: draft.icon, theme: draft.theme };
      if (space) {
        SkeinSpaces.updateSpace(space.id, { name: label, ...values });
      } else {
        const created = SkeinSpaces.createSpace(label, values);
        if (created) {
          SkeinSpaces.switchTo(win, created.id);
        }
      }
      this.close(win);
    };

    function section(label, ...nodes) {
      const box = h("section", "skein-se-section");
      box.append(h("h2", "", { text: label }), ...nodes);
      return box;
    }

    const sync = () => {
      const hex = colorValue(draft.color);
      preview.style.setProperty("--skein-space-tint", hex);
      if (draft.theme.color2) {
        preview.style.setProperty("--skein-space-tint-2", colorValue(draft.theme.color2));
        second.value = colorValue(draft.theme.color2);
      } else {
        preview.style.removeProperty("--skein-space-tint-2");
        // Show the colour "Auto" derives, so the picker starts from it.
        const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(win.getComputedStyle(probe).color);
        if (m) {
          second.value = "#" + m.slice(1, 4).map(n => Number(n).toString(16).padStart(2, "0")).join("");
        }
      }
      preview.style.setProperty("--skein-theme-amount", String(draft.theme.amount / 100));
      preview.setAttribute("skein-theme", draft.theme.style);
      preview.toggleAttribute("skein-grain", draft.theme.grain);
      pvIcon.style.backgroundImage = draft.icon ? `url("${ICON_BASE}${draft.icon}.svg")` : "";
      pvIcon.toggleAttribute("dot", !draft.icon);
      pvName.textContent = draft.name.trim() || "Space name";
      for (const [id, b] of iconButtons) {
        b.setAttribute("aria-selected", id === draft.icon);
      }
      none.setAttribute("aria-pressed", !draft.icon);
      for (const [key, b] of swatchButtons) {
        b.setAttribute("aria-checked", key === draft.color);
      }
      const isCustom = !Object.hasOwn(SPACE_PALETTE, draft.color);
      custom.toggleAttribute("checked", isCustom);
      custom.style.setProperty("--swatch", isCustom ? hex : "transparent");
      if (isCustom) {
        picker.value = hex;
      } else if (picker.value === "#000000") {
        picker.value = hex;
      }
      for (const [style, b] of styleButtons) {
        b.setAttribute("aria-checked", style === draft.theme.style);
      }
      amount.value = String(draft.theme.amount);
      amount.disabled = draft.theme.style === "mono";
      grain.checked = draft.theme.grain;
      autoSecond.setAttribute("aria-pressed", !draft.theme.color2);
      sheet.style.setProperty("--skein-se-accent", hex);
      name.removeAttribute("aria-invalid");
    };
    sync();

    overlay.addEventListener("mousedown", e => e.target === overlay && this.close(win));
    overlay.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!newContainer.hidden) {
          newContainer.hidden = true;
          return;
        }
        this.close(win);
      } else if (e.key === "Enter" && (e.target === name || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submit();
      } else if (e.key === "Enter" && e.target === ncName) {
        e.preventDefault();
        ncCreate.click();
      }
    });
    win._skeinEditorReturn = doc.activeElement;
    doc.documentElement.append(overlay);
    doc.documentElement.setAttribute("skein-editor-open", "");
    win.SkeinSpaceEditorState = { draft, submit, overlay };
    name.focus();
  },

  isOpen(win) {
    return !!win.document.getElementById("skein-space-editor");
  },

  close(win, { restoreFocus = true } = {}) {
    const overlay = win.document.getElementById("skein-space-editor");
    if (!overlay) {
      return;
    }
    overlay.remove();
    win.document.documentElement.removeAttribute("skein-editor-open");
    win.SkeinSpaceEditorState = null;
    if (restoreFocus) {
      const back = win._skeinEditorReturn;
      (back?.isConnected ? back : win.gBrowser.selectedBrowser).focus?.();
    }
    win._skeinEditorReturn = null;
  },
};
