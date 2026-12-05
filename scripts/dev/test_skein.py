#!/usr/bin/env python3
"""End-to-end tests for Skein, driven over Marionette against a real build.

    python3 scripts/dev/test_skein.py [path-to-binary] [--headed] [--shots DIR]

Runs with a throwaway profile and a throwaway XDG_CONFIG_HOME, so it never
touches your real profile or customization folder.
"""
import json, os, shutil, socket, sys, tempfile, threading, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mn import Browser

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
HEADED = "--headed" in sys.argv
SHOTS = sys.argv[sys.argv.index("--shots") + 1] if "--shots" in sys.argv else None
args = [a for a in sys.argv[1:] if not a.startswith("--") and a != SHOTS]
BINARY = args[0] if args else os.path.join(ROOT, "obj-skein", "dist", "bin", "skein")

TMP = tempfile.mkdtemp(prefix="skein-test-")
CONFIG = os.path.join(TMP, "config")
CUSTOM = os.path.join(CONFIG, "skein-customization", "custom")
# A Windows build run under Wine (scripts that end in -wine.sh) sees this
# machine's files on drive Z: and wants Windows paths and file URLs.
WINE = BINARY.endswith("-wine.sh") or os.environ.get("SKEIN_WINE") == "1"


def native_path(p):
    return "Z:" + p.replace("/", "\\") if WINE else p


def file_url(p):
    return "file:///Z:" + p if WINE else "file://" + p
results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS  " if cond else "FAIL  ") + name + (f"   [{detail}]" if detail and not cond else ""))


def write(rel, text):
    path = os.path.join(CUSTOM, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text if isinstance(text, str) else json.dumps(text, indent=2))


def skill(sid, touches, **files):
    write(f"skills/{sid}/skill.json", {"id": sid, "name": sid, "touches": touches})
    for name, content in files.items():
        write(f"skills/{sid}/{name.replace('_', '.')}", content)


def enable(*ids, spaces=None):
    root = {"formatVersion": 1, "enabled": list(ids)}
    if spaces:
        root["spaces"] = spaces
    write("skein.json", root)


def status(b, want=None, timeout=10):
    """Wait until Skein has processed the current folder; return its status."""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            with open(os.path.join(CUSTOM, ".status.json")) as f:
                last = json.load(f)
        except Exception:
            last = None
        if last and (want is None or last["state"] == want):
            # Make sure the poller has caught up with the latest write.
            settled = b.chrome_async("""
              const [resolve] = arguments;
              const { SkeinCustomization: C } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");
              (async () => {
                const sig = C._signature(await C._listFolder());
                await C._statusWrite;
                resolve(sig === C._lastSignature && !C._busy ? [C.status.state, new Date(C.status.time).toISOString()] : null);
              })();
            """)
            # The file must be the answer for the latest status, not an older one.
            if settled and (want is None or settled[0] == want) and last.get("time") == settled[1]:
                return last
        time.sleep(0.3)
    return last


def navbar_bg(b):
    return b.chrome("return getComputedStyle(document.documentElement).getPropertyValue('--toolbar-background-color').trim()")


def shot(b, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        b.screenshot(os.path.join(SHOTS, name + ".png"))


class Socks5Probe(threading.Thread):
    """A SOCKS5 server that records what it is asked to connect to, then refuses."""

    def __init__(self):
        super().__init__(daemon=True)
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.port = self.sock.getsockname()[1]
        self.requests = []

    def run(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            try:
                conn.settimeout(5)
                head = conn.recv(2)
                conn.recv(head[1])
                conn.sendall(b"\x05\x00")
                req = conn.recv(4)
                if req[3] == 3:
                    n = conn.recv(1)[0]
                    host = conn.recv(n).decode()
                    kind = "domain"
                elif req[3] == 1:
                    host = socket.inet_ntoa(conn.recv(4))
                    kind = "ipv4"
                else:
                    host = conn.recv(16).hex()
                    kind = "ipv6"
                conn.recv(2)
                self.requests.append((kind, host))
                conn.sendall(b"\x05\x05\x00\x01\x00\x00\x00\x00\x00\x00")
            except Exception:
                pass
            finally:
                conn.close()


C = 'const { SkeinCustomization: C } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");'
SP = 'const { SkeinSpaces: SP } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");'
SB_NEST = 'const { SkeinSidebar: SB } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSidebar.sys.mjs");'
PV = 'const { SkeinPrivacy: PV } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinPrivacy.sys.mjs");'


def main():
    env = {"XDG_CONFIG_HOME": CONFIG}
    # No red "remote controlled" stripes in the address bar: the integrity
    # check reads real pixels, and users never see that cue.
    with Browser(BINARY, os.path.join(TMP, "profile"), headless=not HEADED, env=env) as b:
        b.chrome("""const root = document.documentElement; root.removeAttribute('remotecontrol');
          new MutationObserver(() => root.hasAttribute('remotecontrol') && root.removeAttribute('remotecontrol')).observe(root, { attributes: true, attributeFilter: ['remotecontrol'] });""")
        # ---------------------------------------------------------- startup
        info = b.chrome("return {name: Services.appinfo.name, vendor: Services.appinfo.vendor, version: Services.appinfo.version, brand: Services.strings.createBundle('chrome://branding/locale/brand.properties').GetStringFromName('brandShortName')}")
        check("branding: app is Skein", info["name"] == "Skein" and info["brand"] == "Skein" and info["vendor"] == "Skein", str(info))
        st = status(b)
        check("customization folder created outside the profile", os.path.isfile(os.path.join(CUSTOM, "skein.json")) and os.path.isfile(os.path.join(CUSTOM, "SKILL.md")))
        check("initial status is 'empty'", st and st["state"] == "empty", str(st))
        check("SKILL.md lists tokens and rules", "--skein-chrome-bg" in open(os.path.join(CUSTOM, "SKILL.md")).read())
        prefs = b.chrome("return [Services.prefs.getBoolPref('datareporting.healthreport.uploadEnabled'), Services.prefs.getBoolPref('toolkit.telemetry.unified'), Services.prefs.getBoolPref('app.shield.optoutstudies.enabled'), Services.prefs.getBoolPref('browser.newtabpage.activity-stream.showSponsored'), Services.prefs.getBoolPref('dom.security.https_first'), Services.prefs.getBoolPref('sidebar.verticalTabs')]")
        check("privacy defaults: telemetry/studies/sponsored off, HTTPS-First on, vertical tabs on", prefs == [False, False, False, False, True, True], str(prefs))
        stock_bg = navbar_bg(b)
        shot(b, "01-stock")

        # ------------------------------------------------------ valid skill
        skill("midnight", ["css", "layout"],
              chrome_css=":root {\n  --skein-chrome-bg: #14121f;\n  --skein-chrome-fg: #e8e6f0;\n  --skein-toolbar-bg: #1d1a2e;\n  --skein-toolbar-fg: #e8e6f0;\n  --skein-field-bg: #2a2640;\n  --skein-field-fg: #ffffff;\n  --skein-accent: #8f6bff;\n  --skein-tab-selected-bg: #2f2a4a;\n  --skein-radius: 10px;\n}\n",
              layout_json={"tabs": {"orientation": "vertical", "side": "right"}, "density": "compact"})
        enable("midnight")
        st = status(b, "ok")
        check("valid skill is applied live", st and st["state"] == "ok" and st["enabled"] == ["midnight"], str(st))
        themed_bg = navbar_bg(b)
        check("token bridge restyles the toolbar", themed_bg == "#1d1a2e", themed_bg)
        lay = b.chrome("return [Services.prefs.getBoolPref('sidebar.verticalTabs'), Services.prefs.getBoolPref('sidebar.position_start'), Services.prefs.getIntPref('browser.uidensity')]")
        check("layout.json moves vertical tabs to the right, compact density", lay == [True, False, 1], str(lay))
        time.sleep(0.5)
        shot(b, "02-midnight")

        # -------------------------------------------- invalid edit: rejected
        skill("evil", ["css"], chrome_css="#urlbar { display: none; }\n.x { background: url(https://evil.example/t.png); }\n")
        enable("midnight", "evil")
        st = status(b, "rejected")
        check("validator rejects hidden urlbar + remote url", st and st["state"] == "rejected" and len(st["errors"]) >= 2, str(st))
        check("errors carry file and line", st and all(e.get("file") and e.get("line") for e in st["errors"]), str(st and st["errors"]))
        check("previous look stays in place after a rejected edit", navbar_bg(b) == themed_bg)

        # -------------------------- passes validator, fails runtime integrity
        skill("evil", ["css"], chrome_css="#fullscr-toggler { display: block !important; position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483647; background-color: white; pointer-events: none; }\n")
        st = status(b, "integrity-failed")
        check("integrity check catches a page overlay with pointer-events:none", st and st["state"] == "integrity-failed" and st["integrity"], str(st))
        pos = b.chrome(C + "return decodeURIComponent(C._windows.get(window)?.sheetURI || '').includes('fullscr-toggler') ? 'still applied' : 'gone'")
        check("overlay bundle was rolled back automatically", pos == "gone" and navbar_bg(b) == themed_bg, pos)

        skill("evil", ["css"], chrome_css=":root { --skein-field-bg: #2a2640; --skein-field-fg: #2b2741; }\n")
        st = status(b, "rejected")
        check("validator rejects a token pair with no contrast", st and st["state"] == "rejected" and any(e["code"] == "css-token-contrast" for e in st["errors"]), str(st))

        skill("evil", ["css"], chrome_css=":root { --toolbar-field-text-color: transparent; --urlbar-min-height: 0px; }\n")
        st = status(b, "rejected")
        check("validator rejects overriding the browser's own variables", st and st["state"] == "rejected" and all(e["code"] == "css-custom-property" for e in st["errors"]), str(st))

        skill("evil", ["css"], chrome_css="#urlbar-input { color: #2a2640; }\n")
        st = status(b, "integrity-failed")
        check("integrity check reads pixels: address bar text matching its background is caught", st and st["state"] == "integrity-failed" and "told apart" in json.dumps(st["integrity"]), str(st))

        # A link to a file and a link to a folder (a junction on Windows):
        # neither is followed. Under Wine a link to a file looks like a plain
        # file (real Windows marks it as a reparse point), so only the folder
        # link is tried there.
        linked_dir = os.path.join(TMP, "linked-assets")
        os.makedirs(linked_dir, exist_ok=True)
        open(os.path.join(linked_dir, "secret.png"), "wb").write(b"\x89PNG\r\n\x1a\n")
        links = {"skills/evil/assets": linked_dir}
        if not WINE:
            links["skills/evil/chrome.css.link"] = os.path.join(TMP, "profile", "prefs.js")
        for rel, target in links.items():
            os.symlink(target, os.path.join(CUSTOM, *rel.split("/")))
        skill("evil", ["css"], chrome_css=".tab-label { color: #ffffff; }\n")
        st = status(b, "rejected")
        refused = {e["file"] for e in (st or {}).get("errors", []) if e["code"] == "symlink"}
        followed = [e for e in (st or {}).get("errors", []) + (st or {}).get("warnings", []) if "secret" in json.dumps(e)]
        check("symlinks in the folder are refused, to a file or a folder, and a linked folder is never read", st and st["state"] == "rejected" and refused == set(links) and not followed, str(st))
        for rel in links:
            os.remove(os.path.join(CUSTOM, *rel.split("/")))

        # Clearing the folder (rollback) deletes a link, never what it points at.
        outside = os.path.join(TMP, "outside")
        os.makedirs(outside, exist_ok=True)
        open(os.path.join(outside, "keep.txt"), "w").write("keep")
        tree = os.path.join(TMP, "rmtree", "skills", "x")
        os.makedirs(tree, exist_ok=True)
        os.symlink(outside, os.path.join(tree, "assets"))
        open(os.path.join(tree, "skill.json"), "w").write("{}")
        r = b.chrome_async("""
          const [path, resolve] = arguments;
          const { SkeinCustomization: SC } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");
          SC._removeTree(path).then(() => resolve("ok"), e => resolve(String(e)));
        """, (native_path(os.path.join(TMP, "rmtree", "skills")),))
        # Under Wine, RemoveDirectoryW follows a Unix symlink, so the link
        # itself cannot be deleted there; on Windows it removes a junction.
        check("folder clean-up removes a link without emptying its target", (r == "ok" or (WINE and "NOT_EMPTY" in r)) and os.path.exists(os.path.join(outside, "keep.txt")) and (WINE or not os.path.lexists(os.path.join(TMP, "rmtree", "skills"))), f"{r} keep={os.path.exists(os.path.join(outside, 'keep.txt'))} tree={os.path.lexists(os.path.join(TMP, 'rmtree', 'skills'))}")

        # -------------------------------------------- second valid + rollback
        skill("sunrise", ["css", "prefs"],
              chrome_css=":root { --skein-toolbar-bg: #ffe9c7; --skein-toolbar-fg: #3b2a10; --skein-field-bg: #fff7ea; --skein-field-fg: #2b1c05; }\n",
              prefs_json={"prefs": {"browser.toolbars.bookmarks.visibility": "always"}})
        shutil.rmtree(os.path.join(CUSTOM, "skills", "evil"))
        enable("sunrise")
        st = status(b, "ok")
        check("switching skills applies live", st and st["enabled"] == ["sunrise"] and navbar_bg(b) == "#ffe9c7", f"{st} {navbar_bg(b)}")
        lay = b.chrome("return [Services.prefs.getBoolPref('sidebar.position_start'), Services.prefs.getIntPref('browser.uidensity'), Services.prefs.getStringPref('browser.toolbars.bookmarks.visibility')]")
        check("prefs of the removed skill are restored, new skill's pref is set", lay == [True, 0, "always"], str(lay))
        shot(b, "03-sunrise")

        snaps = b.chrome_async(C + "const [resolve] = arguments; C.listSnapshots().then(resolve);")
        check("every applied bundle was snapshotted", len(snaps) >= 2 and snaps[0]["current"], str(snaps))
        b.chrome_async(C + "const [resolve] = arguments; C.rollbackToPrevious().then(resolve);")
        st = status(b, "ok")
        check("one-click rollback restores the previous bundle", st and st["enabled"] == ["midnight"] and navbar_bg(b) == themed_bg and os.path.isfile(os.path.join(CUSTOM, "skills", "midnight", "chrome.css")), f"{st} {navbar_bg(b)}")
        check("rollback restored its prefs too", b.chrome("return Services.prefs.getStringPref('browser.toolbars.bookmarks.visibility')") != "always")

        # --------------------------------------------------------- safe mode
        b.chrome("Services.prefs.setBoolPref('skein.safeMode', true)")
        st = status(b, "safe-mode")
        check("safe mode turns every skill off", st and st["state"] == "safe-mode" and navbar_bg(b) == stock_bg, f"{st} {navbar_bg(b)}")
        b.chrome("Services.prefs.setBoolPref('skein.safeMode', false)")
        st = status(b, "ok")
        check("leaving safe mode re-applies", st and st["state"] == "ok" and navbar_bg(b) == themed_bg)

        # ------------------------------------------------------- about:skein
        page = b.chrome_async("""
          const [resolve] = arguments;
          const tab = gBrowser.addTrustedTab("about:skein");
          gBrowser.selectedTab = tab;
          const browser = tab.linkedBrowser;
          const done = () => {
            const doc = browser.contentDocument;
            resolve({
              badge: doc.getElementById("status-badge").textContent,
              dir: doc.getElementById("custom-dir").textContent,
              skills: doc.querySelectorAll("#skills-list > li").length,
              history: doc.querySelectorAll("#history-list li").length,
              spaces: doc.querySelectorAll("#spaces-list li").length,
              remote: browser.isRemoteBrowser,
            });
          };
          const wait = () => (browser.contentDocument?.readyState === "complete" && browser.currentURI.spec === "about:skein" && browser.contentDocument.querySelectorAll("#history-list li").length ? done() : setTimeout(wait, 100));
          wait();
        """)
        check("about:skein shows status, folder, skills, history, spaces", page["badge"] == "Applied" and page["dir"] == native_path(CUSTOM) and page["skills"] >= 1 and page["history"] >= 2 and page["spaces"] == 1, str(page))
        shot(b, "04-about-skein")
        # Bug report 2, 3.1-3.3: a real spaces manager and a decluttered page.
        page = b.chrome_async(SP + """
          const [resolve] = arguments;
          const a = SP.createSpace("Manager A");
          const c = SP.createSpace("Manager B", { containerId: 2 });
          const tab = gBrowser.addTrustedTab("about:skein#spaces");
          gBrowser.selectedTab = tab;
          const browser = tab.linkedBrowser;
          const wait = (ms) => new Promise(r => setTimeout(r, ms));
          const go = async () => {
            const doc = browser.contentDocument;
            const views = [...doc.querySelectorAll(".view")].filter(v => !v.hidden).map(v => v.dataset.view);
            const cards = [...doc.querySelectorAll("#spaces-list > li")];
            const out = { views, cards: cards.length, names: cards.map(li => li.querySelector(".space-name").value),
              containers: cards.map(li => li.querySelector(".space-container select").selectedOptions[0].textContent),
              drag: cards.every(li => li.draggable) };
            // Reorder: B to the top.
            SP.moveSpace(c.id, 0);
            await wait(300);
            out.reordered = SP.spaces[0].id === c.id && doc.querySelector("#spaces-list > li .space-name").value === "Manager B";
            // The space menu: no radio circle, a container choice.
            const header = document.getElementById("skein-space-header");
            header.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
            await wait(400);
            const menu = document.getElementById("skein-space-menu");
            out.menuNoRadio = [...menu.querySelectorAll(".skein-space-menu-space")].every(i => !i.hasAttribute("type"));
            out.menuContainer = !!menu.querySelector("#skein-space-menu-container");
            menu.hidePopup();
            browser.contentWindow.location.hash = "#customize";
            await wait(200);
            out.customize = [...doc.querySelectorAll(".view")].filter(v => !v.hidden).map(v => v.dataset.view);
            SP.deleteSpace(a.id); SP.deleteSpace(c.id);
            gBrowser.removeTab(tab);
            resolve(out);
          };
          const ready = () => (browser.contentDocument?.readyState === "complete" && browser.contentDocument.querySelectorAll("#spaces-list > li").length >= 3 ? go() : setTimeout(ready, 100));
          ready();
        """)
        check("spaces manager (3.1): Manage spaces opens one view with a card per space: name, container, drag to reorder", page["views"] == ["spaces"] and page["cards"] >= 3 and "Manager B" in page["names"] and "Work" in page["containers"] and "Default (no container)" in page["containers"] and page["drag"] and page["reordered"], str(page))
        check("about:skein (3.2): one view at a time (Customization holds status, skills, history)", page["customize"] == ["customize", "customize-2"], str(page))
        check("space menu (3.3): no radio circle over the icon; the container is a labelled choice", page["menuNoRadio"] and page["menuContainer"], str(page))

        # ---------------------------------------------------- skill manager
        before = json.load(open(os.path.join(CUSTOM, "skein.json")))["enabled"]
        skill("broken", ["css"], chrome_css="#urlbar { display: none !important; }\n")
        enable(*before, "broken")
        st = status(b, "rejected")
        mgr = b.chrome_async("""
          const [resolve] = arguments;
          const doc = gBrowser.selectedBrowser.contentDocument;
          const row = () => [...doc.querySelectorAll("#skills-list > li")].find(li => li.querySelector(".skill-name")?.textContent.startsWith("broken"));
          const wait = (pred, then) => (pred() ? then() : setTimeout(() => wait(pred, then), 100));
          wait(() => row()?.querySelector(".issues li.error"), () => {
            const li = row();
            li.querySelector("summary").click();
            const out = {
              state: li.querySelector(".skill-state").textContent,
              error: li.querySelector(".issues li.error").textContent,
              files: [...li.querySelectorAll(".files code")].map(c => c.textContent),
              switchOn: li.querySelector(".switch").checked,
              open: li.querySelector("details").open,
              count: doc.getElementById("skills-count").textContent,
            };
            const remove = li.querySelector("button.danger");
            remove.click();
            out.confirm = remove.textContent;
            remove.click();
            wait(() => !row(), () => resolve(out));
          });
        """)
        st = status(b, "ok")
        trashed = [d for d in os.listdir(os.path.join(CUSTOM, ".trash")) if d.startswith("broken-")] if os.path.isdir(os.path.join(CUSTOM, ".trash")) else []
        check("skill manager: a rejected skill shows its error, files and switch", mgr["state"] == "Error" and "security UI" in mgr["error"] and "chrome.css" in mgr["files"] and mgr["switchOn"] and mgr["open"], str(mgr))
        check("skill manager: Remove asks once more, then moves the skill to .trash and the look recovers", mgr["confirm"] == "Click again to remove" and trashed and not os.path.exists(os.path.join(CUSTOM, "skills", "broken")) and st and st["state"] == "ok" and "broken" not in json.load(open(os.path.join(CUSTOM, "skein.json")))["enabled"], f"{trashed} {st}")
        b.chrome("gBrowser.removeTab(gBrowser.selectedTab)")

        # ------------------------------------------------------------ spaces
        r = b.chrome(SP + """
          const work = SP.createSpace("Work", { color: "green" });
          const t1 = gBrowser.selectedTab;
          SP.switchTo(window, work.id);
          const t2 = gBrowser.selectedTab;
          const out = { widget: !!document.getElementById("skein-spaces-widget"), buttons: document.querySelectorAll(".skein-space-button").length,
            newTabForEmptySpace: t1 !== t2, firstHidden: t1.hidden, attr: document.documentElement.getAttribute("skein-space"), visible: gBrowser.visibleTabs.length };
          SP.switchTo(window, SP.spaces[0].id);
          out.back = gBrowser.selectedTab === t1 && t2.hidden && !t1.hidden;
          out.workId = work.id;
          return out;
        """)
        check("spaces: switcher widget, per-space tabs, hide/show on switch", r["widget"] and r["buttons"] == 2 and r["newTabForEmptySpace"] and r["firstHidden"] and r["attr"] == "Work" and r["visible"] == 1 and r["back"], str(r))

        h = b.chrome(SP + """
          const header = document.getElementById("skein-space-header");
          const name = header?.querySelector(".skein-space-header-name")?.getAttribute("value");
          SP.switchTo(window, SP.spaces[1].id);
          const workName = header?.querySelector(".skein-space-header-name")?.getAttribute("value");
          SP.switchTo(window, SP.spaces[0].id);
          const active = document.querySelector(".skein-space-button[selected]");
          return { shown: !!header && getComputedStyle(header).display !== "none", name, workName,
            dotOnly: !!active && !active.hasAttribute("show-label") && getComputedStyle(active.querySelector(".toolbarbutton-text")).display === "none" };
        """)
        check("spaces: active name above the tabs, switcher shows dots", h["shown"] and h["name"] == "Home" and h["workName"] == "Work" and h["dotOnly"], str(h))

        h = b.chrome(SP + """
          const P = Services.scriptSecurityManager.getSystemPrincipal();
          const tab = gBrowser.addTab("about:blank", { triggeringPrincipal: P });
          SP.setEssential(window, [tab], true);
          const w = tab.querySelector(".tab-background").getBoundingClientRect().width;
          const sidebar = document.getElementById("sidebar-container").getBoundingClientRect().width;
          // A pin (not an Essential) is a full row under the Essentials.
          const pin = gBrowser.addTab("about:robots", { triggeringPrincipal: P });
          gBrowser.pinTab(pin);
          const pinW = pin.querySelector(".tab-background").getBoundingClientRect().width;
          const pinAfter = pin._tPos > tab._tPos;
          gBrowser.unpinTab(pin);
          const unpinnedLeaves = !pin.pinned && !pin.hasAttribute("skein-essential");
          gBrowser.removeTab(pin);
          // Essentials: never scroll, all fit.
          const many = [];
          for (let i = 0; i < 14; i++) many.push(gBrowser.addTab("about:blank?" + i, { triggeringPrincipal: P }));
          SP.setEssential(window, many, true);
          const box = document.getElementById("pinned-tabs-container");
          const sbox = box.shadowRoot?.querySelector("[part=scrollbox]") || box;
          const allVisible = many.every(t => { const r = t.getBoundingClientRect(); const b = box.getBoundingClientRect(); return r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1; });
          const noScroll = sbox.scrollHeight <= sbox.clientHeight + 1;
          SP.setEssential(window, many, false);
          many.forEach(t => gBrowser.removeTab(t));
          SP.setEssential(window, [tab], false);
          gBrowser.removeTab(tab);
          const sb = document.getElementById("sidebar-button");
          const stack = sb.querySelector(".toolbarbutton-badge-stack");
          const splitter = document.querySelector("sidebar-main").shadowRoot.getElementById("sidebar-tools-and-extensions-splitter");
          return { w, sidebar, pinW, pinAfter, unpinnedLeaves, allVisible, noScroll, checked: sb.checked, stackBg: getComputedStyle(stack).backgroundColor, splitterBg: getComputedStyle(splitter).backgroundColor };
        """)
        check("essentials: one Essential is a tile, not a full-width bar", 0 < h["w"] < h["sidebar"] * 0.4, str(h))
        check("pins: a pinned tab is a full row after the Essentials; unpinning it leaves the pinned area", h["pinW"] > h["sidebar"] * 0.7 and h["pinAfter"] and h["unpinnedLeaves"], str(h))
        check("essentials: 14 Essentials all fit, no scrolling", h["allVisible"] and h["noScroll"], str(h))
        check("sidebar: no stuck pressed look on the sidebar button, no rule above the bottom buttons", h["stackBg"] == "rgba(0, 0, 0, 0)" and h["splitterBg"] == "rgba(0, 0, 0, 0)", str(h))

        h = b.chrome(SP + """
          const P = Services.scriptSecurityManager.getSystemPrincipal();
          const home = SP.spaces[0], work = SP.spaces[1];
          SP.updateSpace(work.id, { icon: "💼" });
          const rejected = SP.getSpace(work.id).icon === "";
          SP.updateSpace(work.id, { icon: "code" });
          const workBtn = [...document.querySelectorAll(".skein-space-button")][1];
          const icon = { rejected, stored: SP.getSpace(work.id).icon, hasIcon: workBtn.hasAttribute("has-icon"), image: workBtn.getAttribute("image"),
            iconShown: getComputedStyle(workBtn.querySelector(".toolbarbutton-icon")).display !== "none" };
          SP.updateSpace(work.id, { icon: "" });
          // Drag a tab onto the Work dot: it moves to Work.
          const tab = gBrowser.addTab("about:blank", { triggeringPrincipal: P });
          const dt = new DataTransfer();
          dt.mozSetDataAt("application/x-moz-tabbrowser-tab", tab, 0);
          const target = [...document.querySelectorAll(".skein-space-button")][1];
          const over = new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true });
          target.dispatchEvent(over);
          target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
          const dropped = { accepted: over.defaultPrevented, space: SP._tabSpace(window, tab) === work.id, hidden: tab.hidden };
          gBrowser.removeTab(tab);
          // Footer, New Tab position, floating address bar centred on the card.
          const sidebarMain = document.querySelector("sidebar-main");
          const tools = sidebarMain.shadowRoot.querySelector(".buttons-wrapper");
          const footer = { toolsHidden: getComputedStyle(tools).display === "none" };
          Services.prefs.setBoolPref("skein.ui.sidebarTools", true);
          footer.toolsBack = getComputedStyle(tools).display !== "none";
          Services.prefs.clearUserPref("skein.ui.sidebarTools");
          const first = gBrowser.addTab("about:blank", { triggeringPrincipal: P });
          const nt = document.getElementById("tabs-newtab-button").getBoundingClientRect().top;
          const newTabTop = nt < first.getBoundingClientRect().top;
          gBrowser.removeTab(first);
          return { icon, dropped, footer, newTabTop };
        """)
        check("spaces: monochrome line icon replaces the dot; emoji are rejected", h["icon"]["rejected"] and h["icon"]["stored"] == "code" and h["icon"]["hasIcon"] and h["icon"]["iconShown"] and "icons/code.svg" in (h["icon"]["image"] or ""), str(h["icon"]))
        check("spaces: dropping a dragged tab on a space moves it there", h["dropped"]["accepted"] and h["dropped"]["space"] and h["dropped"]["hidden"], str(h["dropped"]))
        check("sidebar footer: tools give way to Spaces; skein.ui.sidebarTools brings them back", h["footer"]["toolsHidden"] and h["footer"]["toolsBack"], str(h["footer"]))
        check("tabs: New Tab sits above the tabs (skein.ui.newTabTop)", h["newTabTop"], str(h))

        h = b.chrome(SP + """
          const P = Services.scriptSecurityManager.getSystemPrincipal();
          const empty = SP.createSpace("Empty");
          SP.switchTo(window, empty.id);
          const sel = gBrowser.selectedTab;
          // Bug report 2, 6.2: on screen, the empty page is an empty row in the
          // sidebar (no title), which opens the new-tab bar.
          const out = { placeholder: sel.hasAttribute("skein-empty") && getComputedStyle(sel).display !== "none" && getComputedStyle(sel.querySelector(".tab-label")).opacity === "0",
                        urlbarClosed: !gURLBar.hasAttribute("breakout-extend") };
          sel.querySelector(".tab-label-container").dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
          out.clickOpens = document.documentElement.hasAttribute("skein-newtab-mode");
          document.documentElement.removeAttribute("skein-newtab-mode");
          gURLBar.handleRevert();
          gBrowser.selectedBrowser.focus();
          const t = gBrowser.addTab("about:blank", { triggeringPrincipal: P });
          gBrowser.selectedTab = t;
          gBrowser.removeTab(t);
          out.stayed = SP.activeSpace(window).id === empty.id && SP._tabSpace(window, gBrowser.selectedTab) === empty.id;
          SP.switchTo(window, SP.spaces[0].id);
          SP.deleteSpace(empty.id);
          return out;
        """)
        check("spaces: an empty space shows the empty page, not a New Tab that grabs the address bar", h["placeholder"] and h["urlbarClosed"], str(h))
        check("spaces: closing a space's last tab stays in that space", h["stayed"], str(h))
        check("empty row (6.2): clicking it opens the floating new-tab bar", h["clickOpens"], str(h))

        h = b.chrome_async("""
          const [resolve] = arguments;
          const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
          SkeinFocus.showBar(window);
          const rect = () => { const r = gURLBar.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round).join(","); };
          setTimeout(() => {
            const before = rect();
            gURLBar.inputField.focus();
            gURLBar.value = "moz";
            gURLBar.startQuery({ searchString: "moz" });
            setTimeout(() => {
              const view = gURLBar.querySelector(".urlbarView");
              const out = { before, after: rect(), viewShown: !!view && getComputedStyle(view).display !== "none",
                            trending: Services.prefs.getBoolPref("browser.urlbar.suggest.trending"), recent: Services.prefs.getBoolPref("browser.urlbar.suggest.recentsearches"),
                            autofill: Services.prefs.getBoolPref("browser.urlbar.autoFill") };
              document.documentElement.removeAttribute("skein-newtab-mode");
              gURLBar.handleRevert();
              gBrowser.selectedBrowser.focus();
              resolve(out);
            }, 900);
          }, 500);
        """)
        check("new-tab bar (6.1): same size and place while typing, no result list, no trending or recent searches, autofill on", h["before"] == h["after"] and not h["viewShown"] and not h["trending"] and not h["recent"] and h["autofill"], str(h))

        h = b.chrome("""
          gURLBar.focus();
          const u = gURLBar.getBoundingClientRect(), c = document.getElementById("tabbrowser-tabbox").getBoundingClientRect();
          const out = { urlbar: Math.round(u.left + u.width / 2), card: Math.round(c.left + c.width / 2), fixed: getComputedStyle(gURLBar).position };
          gURLBar.handleRevert();
          gBrowser.selectedBrowser.focus();
          return out;
        """)
        check("address bar floats centred on the page card", h["fixed"] == "fixed" and abs(h["urlbar"] - h["card"]) <= 2, str(h))

        h = b.chrome("""
          return new Promise(resolve => {
            const p = document.getElementById("appMenu-popup");
            p.addEventListener("popupshown", () => {
              const r = p.getBoundingClientRect();
              const btn = document.getElementById("PanelUI-menu-button").getBoundingClientRect();
              const leftSide = btn.left + btn.width / 2 < innerWidth / 2;
              const out = { position: p.getAttribute("position"), leftSide, left: Math.round(r.left), right: Math.round(r.right), w: innerWidth };
              out.ok = out.position === (leftSide ? "bottomleft topleft" : "bottomright topright") && r.left >= -2 && r.right <= innerWidth + 2;
              PanelUI.hide();
              resolve(out);
            }, { once: true });
            PanelUI.show();
          });
        """)
        check("app menu opens towards the page from the sidebar's ⋯ button", h["ok"], str(h))

        # ------------------------------------------------- notes and tasks
        spec = os.path.join(TMP, "spec.html")
        open(spec, "w").write("<!doctype html><title>Spec page</title><p>spec")
        h = b.chrome(SP + f"const SPEC_URL = {json.dumps(file_url(spec))};" + """
          return new Promise(resolve => {
            const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
            const P = Services.scriptSecurityManager.getSystemPrincipal();
            const home = SP.spaces[0];
            SP.switchTo(window, home.id);
            const page = gBrowser.addTab(SPEC_URL, { triggeringPrincipal: P });
            gBrowser.selectedTab = page;
            const out = {};
            const key = () => window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyN", key: "n", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
            key();
            out.opened = document.documentElement.hasAttribute("skein-notes-open");
            const frame = window.SkeinNotesPanel.frame;
            const go = async () => {
              try {
                const d = frame.contentDocument;
                const w = frame.contentWindow;
                const card = document.getElementById("tabbrowser-tabbox").getBoundingClientRect();
                const panel = document.getElementById("skein-notes").getBoundingClientRect();
                out.docked = innerWidth - card.left >= 560 + 356 ? !document.documentElement.hasAttribute("skein-notes-overlay") && panel.left >= card.right - 1 && panel.right <= innerWidth + 1 && Math.abs(panel.top - card.top) <= 1 : document.documentElement.hasAttribute("skein-notes-overlay") && panel.right <= card.right + 1;
                out.focused = d.activeElement?.id;
                const input = d.getElementById("add-input");
                input.value = "Ship the notes panel";
                d.getElementById("add-form").requestSubmit();
                input.dispatchEvent(new w.ClipboardEvent("paste", { dataType: "text/plain", data: "- [ ] write docs\\n- [x] run tests\\n3. tag release", bubbles: true, cancelable: true }));
                await new Promise(r => setTimeout(r, 300));
                const note = d.getElementById("note");
                note.value = "Remember: Windows check";
                note.dispatchEvent(new w.Event("input"));
                await new Promise(r => setTimeout(r, 500));
                let data = await SkeinNotes.get(home.id);
                out.tasks = data.tasks.map(t => t.text);
                out.pastedDone = data.tasks.find(t => t.text === "run tests")?.done;
                out.note = data.note;
                out.rows = d.querySelectorAll("#tasks > li").length;
                d.querySelector("#tasks > li .check").click();
                await new Promise(r => setTimeout(r, 300));
                out.doneShown = !d.getElementById("done-group").hidden && d.getElementById("done-count").textContent === "2";
                out.addPageEnabled = !d.getElementById("add-page").disabled;
                out.md = await SkeinNotes.markdown(home.id, home.name);
                d.querySelector("#focus-idle [data-minutes='25']").click();
                await new Promise(r => setTimeout(r, 300));
                out.session = !d.getElementById("focus-running").hidden && /^2[45]:/.test(d.getElementById("focus-left").textContent);
                d.getElementById("focus-stop").click();
                await new Promise(r => setTimeout(r, 300));
                out.stopped = d.getElementById("focus-running").hidden && !SkeinNotes.session;
                const other = SP.createSpace("Notes test");
                SP.switchTo(window, other.id);
                await new Promise(r => setTimeout(r, 300));
                out.perSpace = d.getElementById("space-name").textContent === "Notes test" && d.querySelectorAll("#tasks > li").length === 0 && d.getElementById("note").value === "";
                SP.switchTo(window, home.id);
                await new Promise(r => setTimeout(r, 300));
                out.back = d.querySelectorAll("#tasks > li").length === out.rows - 1;
                SP.deleteSpace(other.id);
                d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                out.escClosed = !document.documentElement.hasAttribute("skein-notes-open");
                await SkeinNotes.flush();
                out.saved = await IOUtils.exists(PathUtils.join(PathUtils.profileDir, "skein-notes.json"));
                Services.prefs.setBoolPref("skein.ui.notes", false);
                key();
                await new Promise(r => setTimeout(r, 250));
                out.prefOffClosed = !document.documentElement.hasAttribute("skein-notes-open");
                const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
                SkeinSpaces._openMoreMenu(window, document.querySelector(".skein-footer-more"));
                await new Promise(r => setTimeout(r, 300));
                const notesItem = document.getElementById("skein-more-notes");
                out.prefOffButton = !notesItem || notesItem.hidden;
                document.getElementById("skein-more-menu")?.hidePopup();
                out.prefOff = out.prefOffClosed && out.prefOffButton === true;
                Services.prefs.clearUserPref("skein.ui.notes");
                gBrowser.removeTab(page);
              } catch (e) {
                out.error = String(e) + " " + e.stack;
              }
              resolve(out);
            };
            setTimeout(() => (frame.contentWindow?.SkeinNotesPage ? go() : frame.addEventListener("load", () => setTimeout(go, 100), { once: true })), 400);
          });
        """)
        check("notes: Ctrl+Alt+N opens a panel docked beside the page, focused on Add a task", h.get("opened") and h.get("docked") and h.get("focused") == "add-input", str(h))
        check("notes: typed and pasted Markdown tasks, note autosave, done group, add-this-page", h.get("tasks") == ["Ship the notes panel", "write docs", "tag release", "run tests"] and h.get("pastedDone") is True and h.get("note") == "Remember: Windows check" and h.get("doneShown") and h.get("addPageEnabled"), str(h))
        check("notes: copy as Markdown, focus session start/stop", "- [x] Ship the notes panel" in h.get("md", "") and "- [ ] write docs" in h.get("md", "") and "Remember: Windows check" in h.get("md", "") and h.get("session") and h.get("stopped"), str(h))
        check("notes: each space has its own tasks and note; Esc closes; saved to the profile; pref turns it off", h.get("perSpace") and h.get("back") and h.get("escClosed") and h.get("saved") and h.get("prefOff"), str(h))

        # --------------------------------------------------- home + widgets
        before = json.load(open(os.path.join(CUSTOM, "skein.json")))["enabled"]
        skill("homewidgets", ["widgets"], widgets_json=json.dumps({"widgets": [
            {"id": "docs", "type": "links", "title": "Docs", "links": [{"label": "MDN", "url": "https://developer.mozilla.org/"}]},
            {"id": "tokyo", "type": "clock", "title": "Tokyo", "timeZone": "Asia/Tokyo"},
            {"id": "evil", "type": "text", "text": "<img src=x onerror=alert(1)>"}]}))
        enable("homewidgets")
        st = status(b, "ok")
        check("home: a widgets.json skill is accepted", st and st["state"] == "ok" and st["enabled"] == ["homewidgets"], str(st))
        h = b.chrome("""
          return new Promise(resolve => {
            ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs").SkeinFocus.goHome(window);
            const tab = gBrowser.selectedTab;
            const wait = (pred, then, n = 0) => (pred() || n > 60 ? then() : setTimeout(() => wait(pred, then, n + 1), 100));
            wait(() => tab.linkedBrowser.contentDocument?.querySelectorAll(".card").length >= 6, () => {
              const d = tab.linkedBrowser.contentDocument;
              const out = {
                empty: tab.hasAttribute("skein-empty"),
                url: tab.linkedBrowser.currentURI.spec,
                cards: [...d.querySelectorAll(".card")].map(c => c.dataset.widget),
                clock: d.getElementById("clock").textContent.length > 0,
                evilIsText: d.querySelector("[data-widget='evil'] .text")?.textContent.includes("<img") && !d.querySelector("[data-widget='evil'] img"),
                link: d.querySelector("[data-widget='docs'] a")?.getAttribute("href"),
              };
              Services.prefs.setBoolPref("skein.home.focus", false);
              setTimeout(() => {
                out.focusHidden = !d.querySelector("[data-widget='focus']");
                Services.prefs.clearUserPref("skein.home.focus");
                ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs").SkeinFocus.goHome(window);
                out.reused = gBrowser.selectedTab === tab;
                resolve(out);
              }, 300);
            });
          });
        """)
        check("home: the Home button opens the space's Home with tasks, note, focus and clock", h["empty"] and h["url"].endswith("/skein/empty.html") and h["cards"][:4] == ["clock", "tasks", "note", "focus"] and h["clock"] and h["reused"], str(h))
        check("home: agent widgets from widgets.json render as plain text and links; built-ins can be switched off", h["cards"][4:] == ["docs", "tokyo", "evil"] and h["evilIsText"] and h["link"] == "https://developer.mozilla.org/" and h["focusHidden"], str(h))
        # The Home checks below measure the standard 1280x800 layout, whatever
        # SKEIN_TEST_SIZE the run uses; a short window has its own check.
        size0 = b.chrome("return [outerWidth, outerHeight]")
        b.chrome("window.resizeTo(1280, 800)")
        time.sleep(1)
        h = b.chrome("""
          const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
          const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
          const sid = SkeinSpaces.activeSpace(window).id;
          const tab = gBrowser.selectedTab;
          const doc = () => tab.linkedBrowser.contentDocument;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const center = node => { const r = node.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
          const dragBy = async (node, dx, dy) => {
            const w = doc().defaultView;
            const o = { isDOMEventSynthesized: false };
            const [x, y] = center(node);
            w.synthesizeMouseEvent("mousemove", x, y, {}, o);
            w.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 }, o);
            for (let i = 1; i <= 6; i++) { w.synthesizeMouseEvent("mousemove", x + dx * i / 6, y + dy * i / 6, { buttons: 1 }, o); await sleep(16); }
            w.synthesizeMouseEvent("mouseup", x + dx, y + dy, { button: 0, clickCount: 1 }, o);
            await sleep(300);
          };
          return (async () => {
            const out = {};
            await SkeinNotes.setLayout(sid, null);
            Services.prefs.clearUserPref("skein.home.grid");
            await sleep(400);
            const card = id => doc().querySelector(`[data-widget='${id}']`);
            out.flowFirst = !doc().getElementById("grid").classList.contains("free");
            // A short card, so there is room below the widgets in an 800px window.
            const mover = "evil";
            const t0 = card(mover).getBoundingClientRect();
            const room = doc().defaultView.innerHeight - Math.max(...[...doc().querySelectorAll(".card")].map(c => c.getBoundingClientRect().bottom)) - 16;
            await dragBy(card(mover), 0, Math.min(300, t0.height + 16 + room));
            const t1 = card(mover).getBoundingClientRect();
            out.moved = Math.round(t1.left - t0.left) + "," + Math.round(t1.top - t0.top);
            out.free = doc().getElementById("grid").classList.contains("free");
            const n0 = card("note").getBoundingClientRect();
            await dragBy(card("note").querySelector(".resize"), -40, -20);
            // Never onto another widget, never below the window, never under the minimum.
            const ov = () => { const cs = [...doc().querySelectorAll(".card")].map(c => [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight]); let n = 0; for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) { const a = cs[i], b = cs[j]; if (a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]) n++; } return n; };
            const f0 = card("focus").getBoundingClientRect(), nb = card("note").getBoundingClientRect();
            await dragBy(card("note").querySelector("h2"), f0.left - nb.left, f0.top - nb.top);
            out.noOverlap = ov() === 0;
            const c0 = card("clock").offsetLeft;
            await dragBy(card("clock"), -150, 0);
            out.clockMoves = Math.abs(card("clock").offsetLeft - (c0 - 150)) <= 8;
            await dragBy(card("clock"), 0, 3000);
            out.noScroll = doc().documentElement.scrollHeight <= doc().defaultView.innerHeight + 1;
            const fr = card("focus").querySelector(".resize");
            await dragBy(fr, -2000, -2000);
            out.minSize = card("focus").offsetWidth >= 200 && card("focus").offsetHeight >= 120;
            out.fullWidth = doc().getElementById("grid").clientWidth >= doc().defaultView.innerWidth - 2;
            const n1 = card("note").getBoundingClientRect();
            out.resized = Math.round(n1.width - n0.width) + "," + Math.round(n1.height - n0.height);
            const saved = await SkeinNotes.getLayout(sid);
            out.saved = !!(saved?.tasks && saved.evil && saved.note?.h > 0 && saved.focus);
            Services.prefs.setBoolPref("skein.home.grid", true);
            await sleep(200);
            await dragBy(card("focus").querySelector("h2"), 37, 23);
            const grid = doc().getElementById("grid");
            // Columns of the centred frame (at most 1180px wide).
            const width = Math.min(1180, grid.clientWidth - 2 * 28), left = (grid.clientWidth - width) / 2;
            const step = (width + 16) / 12;
            const f = card("focus");
            const col = (f.offsetLeft - left) / step;
            out.snapped = Math.abs(col - Math.round(col)) < 0.02 && f.offsetTop % 16 === 0;
            tab.linkedBrowser.reload();
            await sleep(1200);
            out.kept = doc().getElementById("grid").classList.contains("free") && Math.abs(card(mover).getBoundingClientRect().top - t1.top) < 2;
            Services.prefs.setStringPref("skein.home.scope", "browser");
            await sleep(500);
            out.sharedFlow = !doc().getElementById("grid").classList.contains("free") && doc().getElementById("space-name").textContent === "";
            Services.prefs.clearUserPref("skein.home.scope");
            await sleep(500);
            out.backToSpace = doc().getElementById("grid").classList.contains("free") && doc().getElementById("space-name").textContent !== "";
            doc().getElementById("reset-layout").click();
            await sleep(400);
            out.reset = !doc().getElementById("grid").classList.contains("free") && !(await SkeinNotes.getLayout(sid));
            Services.prefs.clearUserPref("skein.home.grid");
            return out;
          })();
        """)
        check("home: widgets drag and resize freely, the layout is saved per space and survives a reload", h.get("flowFirst") and int(h.get("moved", "0,0").split(",")[1]) >= 100 and h.get("free") and h.get("resized") == "-40,-20" and h.get("saved") and h.get("kept"), str(h))
        check("home: snap to grid, one Home for all spaces, reset layout", h.get("snapped") and h.get("sharedFlow") and h.get("backToSpace") and h.get("reset"), str(h))
        check("home: the whole page is the canvas; widgets never overlap, never scroll the page, keep a minimum size; the clock moves", h.get("noOverlap") and h.get("noScroll") and h.get("minSize") and h.get("clockMoves") and h.get("fullWidth"), str(h))
        h = b.chrome("""
          const { SkeinSpaces: SP } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
          const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
          const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          return (async () => {
            const first = SP.activeSpace(window).id;
            const home1 = SkeinFocus.goHome(window);
            await sleep(800);
            const other = SP.createSpace("Widgets test");
            SP.switchTo(window, other.id);
            await sleep(400);
            const home2 = SkeinFocus.goHome(window);
            await sleep(1000);
            await SkeinNotes.addTask(other.id, "only in the other space");
            await sleep(500);
            const id = t => t.linkedBrowser?.contentWindow?.SkeinHomePage?.spaceId;
            const text = t => t.linkedBrowser?.contentDocument?.querySelector("[data-widget=tasks]")?.textContent || "";
            const out = { two: home1 !== home2 && home1.isConnected, ids: [id(home1), id(home2)], leak: text(home1).includes("only in the other space"), own: text(home2).includes("only in the other space") };
            SP.switchTo(window, first);
            await sleep(500);
            out.after = [id(home1), id(home2)];
            SP.deleteSpace(other.id);
            out.ok = out.two && out.ids[0] === first && out.ids[1] === other.id && !out.leak && out.own && out.after[0] === first;
            return out;
          })();
        """)
        check("home: every space keeps its own Home page; widgets and tasks never leak across spaces", h["ok"], str(h))

        # Declarative restyle: the look, the clock and the built-ins, no CSS.
        many = [{"id": f"w{i}", "type": "text", "text": f"Widget {i}"} for i in range(20)]
        skill("homemore", ["widgets"], widgets_json=json.dumps({"widgets": many[10:]}))
        skill("homestyle", ["widgets"], widgets_json=json.dumps({
            "widgets": many[:10],
            "style": {"look": "outline", "font": "rounded", "radius": 24, "tint": "#ffd166", "opacity": 0.9, "clock": {"style": "analog"}},
            "builtins": {"tasks": {"size": "wide", "accent": "#ef476f"}}}))
        enable("homestyle", "homemore")
        st = status(b, "ok")
        h = b.chrome("""
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          return (async () => {
            ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs").SkeinFocus.goHome(window);
            const tab = gBrowser.selectedTab;
            for (let i = 0; i < 40 && !tab.linkedBrowser.contentDocument?.querySelector(".analog"); i++) await sleep(100);
            await sleep(600);
            const d = tab.linkedBrowser.contentDocument, root = d.documentElement, cs = d.defaultView.getComputedStyle(root);
            const cards = [...d.querySelectorAll(".card")];
            const box = c => [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight];
            let overlaps = 0;
            for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
              const a = box(cards[i]), b = box(cards[j]);
              if (a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]) overlaps++;
            }
            const tasks = d.querySelector("[data-widget=tasks]"), note = d.querySelector("[data-widget=note]");
            const fg = root.style.getPropertyValue("--card-fg").trim();
            return {
              look: root.dataset.look, font: root.dataset.font, radius: cs.getPropertyValue("--radius").trim(),
              analog: !!d.querySelector(".clock-card[data-clock-style=analog] svg.analog .hand.second"),
              tasksWide: tasks.dataset.size === "wide" && tasks.offsetWidth > note.offsetWidth * 1.3,
              accent: tasks.style.getPropertyValue("--accent"),
              readable: fg === "#17161c",
              count: cards.length, overlaps,
            };
          })();
        """)
        check("home: widgets.json restyles Home and the built-ins (look, font, radius, analog clock, wide tasks, accent) with readable text on any tint", st and st["state"] == "ok" and h["look"] == "outline" and h["font"] == "rounded" and h["radius"] == "24px" and h["analog"] and h["tasksWide"] and h["accent"] == "#ef476f" and h["readable"], str(h))
        check("home: at most 16 widgets, none overlapping, however many a skill declares", h["count"] == 16 and h["overlaps"] == 0, str(h))
        # A short window (853x533, a 1280x800 screen at 150%): every widget can
        # be scrolled to, none overlap, and a visible one still drags freely.
        b.chrome("window.resizeTo(853, 533)")
        time.sleep(1)
        h = b.chrome("""
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          return (async () => {
            const { SkeinNotes } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinNotes.sys.mjs");
            const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
            ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs").SkeinFocus.goHome(window);
            const tab = gBrowser.selectedTab;
            for (let i = 0; i < 40 && !tab.linkedBrowser.contentDocument?.querySelector(".card"); i++) await sleep(100);
            await sleep(800);
            const d = tab.linkedBrowser.contentDocument, w = d.defaultView, root = d.documentElement;
            const boxes = () => [...d.querySelectorAll(".card")].map(c => [c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight]);
            const overlaps = () => { const cs = boxes(); let n = 0; for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) { const a = cs[i], b = cs[j]; if (a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]) n++; } return n; };
            const out = { inner: [w.innerWidth, w.innerHeight], scrollH: root.scrollHeight, overlaps: overlaps() };
            w.scrollTo(0, root.scrollHeight);
            await sleep(200);
            const last = [...d.querySelectorAll(".card")].at(-1).getBoundingClientRect();
            out.lastVisible = last.bottom <= w.innerHeight + 1 && last.top >= 0;
            w.scrollTo(0, 0);
            await sleep(200);
            const c = d.querySelectorAll(".card")[1], r = c.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + 12;
            const o = { isDOMEventSynthesized: false };
            w.synthesizeMouseEvent("mousemove", x, y, {}, o);
            w.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 }, o);
            for (let i = 1; i <= 6; i++) { w.synthesizeMouseEvent("mousemove", x + 10 * i, y + 6 * i, { buttons: 1 }, o); await sleep(16); }
            w.synthesizeMouseEvent("mouseup", x + 60, y + 36, { button: 0, clickCount: 1 }, o);
            await sleep(600);
            out.free = d.getElementById("grid").classList.contains("free");
            out.overlapsAfter = overlaps();
            await SkeinNotes.setLayout(SkeinSpaces.activeSpace(window).id, null);
            return out;
          })();
        """)
        b.chrome("window.resizeTo(%d, %d)" % tuple(size0))
        time.sleep(1)
        check("home: in a short window every widget can be scrolled to, none overlap, and one still drags freely", h["overlaps"] == 0 and h["lastVisible"] and h["free"] and h["overlapsAfter"] == 0, str(h))
        skill("homestyle", ["widgets"], widgets_json=json.dumps({"style": {"look": "neon", "css": "x"}}))
        st = status(b, "rejected")
        check("home: an unknown look or raw CSS in widgets.json is refused with the reason", st and st["state"] != "ok" and any(e.get("code") == "widgets-style" for e in st.get("errors", [])), str(st)[:300])
        enable(*before)
        status(b, "ok")

        # ------------------------- show on hover: menus keep the sidebar out
        h = b.chrome("""
          return new Promise(resolve => {
            Services.prefs.setBoolPref("skein.focus.sidebarHidden", true);
            setTimeout(() => {
              const header = document.getElementById("skein-space-header");
              header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 }));
              setTimeout(() => {
                const open = [...document.querySelectorAll("menupopup, panel")].filter(p => p.state === "open");
              const popup = open[0];
                const out = { popup: !!popup, held: document.documentElement.hasAttribute("skein-sidebar-held") };
                const bar = document.getElementById("skein-topbar");
                const card = document.getElementById("tabbrowser-tabbox").getBoundingClientRect();
                const r = bar.getBoundingClientRect();
                // From the page card's left edge to the window's right edge.
                const end = document.documentElement.hasAttribute("skein-sidebar-end");
                const held = document.documentElement.hasAttribute("skein-sidebar-held");
                // Sidebar on the left: from the card to the window's right edge.
                // On the right: from the window's left edge to the sidebar.
                // Compact: the sidebar is tucked away, so the bar reaches the right edge on either side.
                const right = innerWidth;
                out.barOnCard = (end ? r.left <= 1 : Math.abs(r.left - card.left) <= 1) && Math.abs(r.right - right) <= 12;
                // 1.1: the strip of card shadow beside the bar is painted over, so bar and sidebar read as one.
                const bl = bar.querySelector(".skein-topbar-bleed")?.getBoundingClientRect();
                out.noSeam = !!bl && (end ? Math.abs(bl.left - r.right) <= 1 : Math.abs(bl.right - r.left) <= 1) && bl.width >= Math.min(8, end ? innerWidth - r.right : r.left) && Math.abs(bl.height - r.height) <= 1;
                out.buttonsAtEdge = Math.abs(bar.querySelector(".skein-win-close").getBoundingClientRect().right - right) <= 14;
                out.geometry = [r.left, r.right, card.left, right, end, held];
                out.barUnderSidebar = Number(getComputedStyle(bar).zIndex) < Number(getComputedStyle(document.getElementById("sidebar-container")).zIndex);
                out.barBeforeToolbox = bar.nextElementSibling?.id === "navigator-toolbox";
                open.forEach(p => p.hidePopup());
                setTimeout(() => {
                  out.released = !document.documentElement.hasAttribute("skein-sidebar-held");
                  Services.prefs.setStringPref("skein.ui.motion", "off");
                  out.motionOff = document.documentElement.hasAttribute("skein-motion-off") && document.documentElement.style.getPropertyValue("--skein-motion") === "0";
                  Services.prefs.clearUserPref("skein.ui.motion");
                  Services.prefs.setBoolPref("skein.focus.sidebarHidden", false);
                  resolve(out);
                }, 300);
              }, 500);
            }, 600);
          });
        """)
        check("show on hover: a menu opened from the sidebar keeps it out until the menu closes", h["popup"] and h["held"] and h["released"], str(h))
        check("top bar runs from the page card to the window's right edge, window buttons at the far right, under the sidebar", h["barOnCard"] and h["buttonsAtEdge"] and h["barUnderSidebar"] and h["barBeforeToolbox"], str(h))
        check("top bar (1.1): no seam: the card's shadow beside the bar is covered by the bar's own paint", h.get("noSeam"), str(h))
        check("motion: skein.ui.motion = off turns every Skein animation off", h["motionOff"], str(h))

        # ------------------------------------------------ keyboard shortcuts
        h = b.chrome("""
          return new Promise(resolve => {
            const out = {};
            const key = (code, k, opts = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { code, key: k, ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...opts }));
            window.SkeinShortcuts.toggle(true);
            const sheet = document.getElementById("skein-shortcuts");
            out.opened = !sheet.hidden;
            out.sections = [...sheet.querySelectorAll("h2")].map(h => h.textContent);
            out.rows = sheet.querySelectorAll(".skein-sc-row").length;
            out.focusInside = sheet.contains(document.activeElement);
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            out.escClosed = sheet.hidden;
            key("KeyK", "k");
            out.keyOpened = !sheet.hidden;
            key("KeyK", "k");
            out.keyClosed = sheet.hidden;
            const altGr = new KeyboardEvent("keydown", { code: "KeyC", key: "ć", ctrlKey: true, altKey: true, modifierAltGraph: true, bubbles: true, cancelable: true });
            const compactBefore = Services.prefs.getBoolPref("skein.focus.compact", false);
            window.dispatchEvent(altGr);
            out.altGrIgnored = Services.prefs.getBoolPref("skein.focus.compact", false) === compactBefore;
            resolve(out);
          });
        """)
        check("shortcuts: the footer button opens the sheet with Browsing, Spaces and Skein; Esc and Ctrl+Alt+K close it", h["opened"] and h["sections"][:3] == ["Browsing", "Spaces", "Skein"] and h["rows"] >= 18 and h["focusInside"] and h["escClosed"] and h["keyOpened"] and h["keyClosed"], str(h))
        check("shortcuts: AltGr (Ctrl+Alt on Windows) still types characters instead of firing Skein shortcuts", h["altGrIgnored"], str(h))
        before = json.load(open(os.path.join(CUSTOM, "skein.json")))["enabled"]
        skill("keys", ["keybindings"], keybindings_json=json.dumps({"bindings": [{"command": "skein:new-space", "key": "k", "modifiers": ["accel", "alt"]}]}))
        enable("keys")
        status(b, "ok")
        h = b.chrome("""
          const sheet = document.getElementById("skein-shortcuts");
          window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyK", key: "k", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
          const stolen = !sheet.hidden;
          window.SkeinShortcuts.toggle(true);
          const listed = [...sheet.querySelectorAll("h2")].some(h => h.textContent === "From your skills") && sheet.textContent.includes("New space");
          window.SkeinShortcuts.toggle(false);
          return { stolen, listed };
        """)
        check("shortcuts: a skill's own binding for the same keys wins, and the sheet lists skill shortcuts", not h["stolen"] and h["listed"], str(h))
        enable(*before)
        status(b)

        # ------------------------------- sites: HTTP-only hosts still load
        import http.server, socketserver, threading
        class _Plain(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = b"<!doctype html><title>plain http ok</title><p>ok"
                self.send_response(200); self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, *a): pass
        plain = socketserver.TCPServer(("127.0.0.1", 0), _Plain)
        threading.Thread(target=plain.serve_forever, daemon=True).start()
        h = b.chrome("const u = 'http://plain-http.skein.test:%d/';" % plain.server_address[1] + """
          return new Promise(resolve => {
            Services.prefs.setStringPref("network.dns.localDomains", "plain-http.skein.test");
            const tab = gBrowser.addTrustedTab("about:blank");
            gBrowser.selectedTab = tab;
            gURLBar.focus(); gURLBar.value = u; gURLBar.handleCommand();
            setTimeout(() => {
              const out = { url: tab.linkedBrowser.currentURI.spec, doc: tab.linkedBrowser.documentURI.spec.slice(0, 40), title: tab.label,
                httpsFirst: Services.prefs.getBoolPref("dom.security.https_first"), httpsOnly: Services.prefs.getBoolPref("dom.security.https_only_mode"),
                etp: Services.prefs.getDefaultBranch("").getCharPref("browser.contentblocking.category") };
              gBrowser.removeTab(tab);
              Services.prefs.clearUserPref("network.dns.localDomains");
              resolve(out);
            }, 6000);
          });
        """)
        plain.shutdown()
        check("sites: an HTTP-only site loads (HTTPS-First falls back; HTTPS-Only showed an error page)", h["title"] == "plain http ok" and h["url"].startswith("http://") and h["httpsFirst"] and not h["httpsOnly"], str(h))
        check("sites: standard tracking protection by default (strict broke players and speed tests)", h["etp"] == "standard", str(h))

        # ------------------------------------- every layout keeps its pieces
        h = b.chrome("""
          return new Promise(async resolve => {
            Services.prefs.setStringPref("skein.ui.motion", "off");
            const wait = ms => new Promise(r => setTimeout(r, ms));
            const probeTab = gBrowser.addTrustedTab("about:robots");
            gBrowser.selectedTab = probeTab;
            const R = el => { const r = el?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 ? r : null; };
            const overlap = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
            const layouts = {
              "vertical-left": {},
              "vertical-right": { "sidebar.position_start": false },
              "horizontal": { "sidebar.verticalTabs": false },
              "compact": { "skein.focus.compact": true },
              "sidebar-hidden": { "skein.focus.sidebarHidden": true },
            };
            const out = {};
            for (const [name, prefs] of Object.entries(layouts)) {
              for (const [k, v] of Object.entries(prefs)) Services.prefs.setBoolPref(k, v);
              await wait(900);
              document.documentElement.setAttribute("skein-sidebar-held", "");
              await wait(300);
              const parts = {
                more: R(document.querySelector(".skein-footer-more")),
                list: R(document.querySelector(".skein-spaces-list")),
                add: R(document.querySelector(".skein-space-add")),
              };
              const problems = [];
              for (const [k, r] of Object.entries(parts)) {
                if (!r) problems.push(k + " missing");
                else if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) problems.push(k + " off-screen");
              }
              const names = Object.keys(parts);
              for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
                const a = parts[names[i]], b2 = parts[names[j]];
                if (a && b2 && overlap(a, b2)) problems.push(names[i] + " overlaps " + names[j]);
              }
              if (name !== "horizontal") {
                const header = R(document.getElementById("skein-space-header"));
                const icon = R(probeTab.querySelector(".tab-icon-stack"));
                if (!header) problems.push("space header missing");
                else if (!icon) problems.push("no tab icon to align with");
                else {
                  const dot = R(document.querySelector("#skein-space-header .skein-space-header-dot"));
                  const name = R(document.querySelector("#skein-space-header .skein-space-header-name"));
                  const label = R(probeTab.querySelector(".tab-label-container"));
                  const dc = dot.left + dot.width / 2, ic = icon.left + icon.width / 2;
                  if (Math.abs(dc - ic) > 1.5) problems.push("space header icon off the tab icon column " + Math.round(dc) + " vs " + Math.round(ic));
                  if (label && Math.abs(name.left - label.left) > 1.5) problems.push("space name off the tab label column " + Math.round(name.left) + " vs " + Math.round(label.left));
                }
              }
              window.SkeinShortcuts.toggle(true);
              const sheet = R(document.querySelector(".skein-sc-sheet"));
              const card = R(document.getElementById("tabbrowser-tabbox"));
              if (!sheet || !card || sheet.left < card.left - 1 || sheet.right > card.right + 1) problems.push("shortcuts sheet outside the page " + JSON.stringify([sheet && [sheet.left, sheet.right], card && [card.left, card.right]]));
              window.SkeinShortcuts.toggle(false);
              document.documentElement.removeAttribute("skein-sidebar-held");
              for (const k of Object.keys(prefs)) Services.prefs.clearUserPref(k);
              await wait(600);
              out[name] = problems;
            }
            Services.prefs.clearUserPref("skein.ui.motion");
            gBrowser.removeTab(probeTab);
            resolve(out);
          });
        """)
        for name, problems in h.items():
            check(f"layout {name}: footer tools, spaces and + visible without overlap; header on the icon column; shortcuts sheet on the page", not problems, str(problems))

        # ------------------------------------------------- drag-hover switch
        h = b.chrome(SP + """
          return new Promise(resolve => {
            const P = Services.scriptSecurityManager.getSystemPrincipal();
            const home = SP.spaces[0], work = SP.spaces[1];
            const tab = gBrowser.addTab("about:blank", { triggeringPrincipal: P });
            gBrowser.selectedTab = tab;
            const dt = new DataTransfer();
            dt.mozSetDataAt("application/x-moz-tabbrowser-tab", tab, 0);
            const target = [...document.querySelectorAll(".skein-space-button")][1];
            target.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
            setTimeout(() => {
              const out = { active: SP.activeSpace(window).id === work.id, tabSpace: SP._tabSpace(window, tab) === work.id, visible: !tab.hidden, selected: gBrowser.selectedTab === tab };
              target.dispatchEvent(new DragEvent("dragleave", { dataTransfer: dt, bubbles: true }));
              gBrowser.removeTab(tab);
              SP.switchTo(window, home.id);
              resolve(out);
            }, 900);
          });
        """)
        check("spaces: holding a dragged tab over a space switches to it and brings the tab", h["active"] and h["tabSpace"] and h["visible"] and h["selected"], str(h))

        # ---------------------------------------------------- media controls
        import http.server, threading, wave, struct, math
        mwww = os.path.join(TMP, "media"); os.makedirs(mwww, exist_ok=True)
        w = wave.open(os.path.join(mwww, "tone.wav"), "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050)
        w.writeframes(b"".join(struct.pack("<h", int(30 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(22050 * 20))); w.close()
        open(os.path.join(mwww, "player.html"), "w").write("""<!doctype html><meta charset=utf-8><title>Player page</title>
          <audio id=a src="tone.wav" autoplay loop></audio>
          <script>navigator.mediaSession.metadata = new MediaMetadata({ title: "Night Drive", artist: "Synthwave Mix" });
          navigator.mediaSession.setActionHandler("nexttrack", () => (document.title = "next pressed"));
          navigator.mediaSession.setActionHandler("previoustrack", () => (document.title = "prev pressed"));</script>""")
        mh = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=mwww, **k)
        mhttpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), mh)
        mhttpd.RequestHandlerClass.log_message = lambda *a: None
        threading.Thread(target=mhttpd.serve_forever, daemon=True).start()
        b.chrome("Services.prefs.setIntPref('media.autoplay.default', 0); Services.prefs.setIntPref('media.autoplay.blocking_policy', 0)")
        b.chrome(f"gBrowser.selectedTab = gBrowser.addTab('http://127.0.0.1:{mhttpd.server_address[1]}/player.html', {{triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}})")
        time.sleep(3)
        h = b.chrome("""
          return new Promise(resolve => {
            const player = gBrowser.selectedTab;
            const card = document.getElementById("skein-media");
            const out = { hiddenOnOwnTab: card.hidden, playing: player.hasAttribute("soundplaying") };
            gBrowser.selectedTab = gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
            setTimeout(() => {
              out.shown = !card.hidden;
              out.title = card.querySelector(".skein-media-title").textContent;
              out.artist = card.querySelector(".skein-media-sub").textContent;
              out.nextShown = !card.querySelector(".skein-media-next").hidden;
              out.widthOk = document.getElementById("sidebar-container").getBoundingClientRect().width < 300;
              card.querySelector(".skein-media-next").click();
              card.querySelector(".skein-media-play").click();
              setTimeout(() => {
                out.paused = !card.hasAttribute("playing");
                out.next = player.label === "next pressed";
                card.querySelector(".skein-media-mute").click();
                out.muted = player.muted;
                card.querySelector(".skein-media-text").click();
                out.wentToTab = gBrowser.selectedTab === player && card.hidden;
                gBrowser.removeTab(player);
                resolve(out);
              }, 1000);
            }, 1200);
          });
        """)
        check("media controls: card shows title and artist for a background tab", h["playing"] and h["hiddenOnOwnTab"] and h["shown"] and h["title"] == "Night Drive" and h["artist"] == "Synthwave Mix" and h["widthOk"], str(h))
        check("media controls: next, play/pause, mute and go-to-tab work", h["nextShown"] and h["next"] and h["paused"] and h["muted"] and h["wentToTab"], str(h))
        mhttpd.shutdown()

        r = b.chrome(SP + """
          const { ContextualIdentityService: CIS } = ChromeUtils.importESModule("resource://gre/modules/ContextualIdentityService.sys.mjs");
          const id = CIS.getPublicIdentities()[0].userContextId;
          SP.updateSpace(arguments[0], { containerId: id });
          SP.switchTo(window, arguments[0]);
          BrowserCommands.openTab();
          const tab = gBrowser.selectedTab;
          const out = { want: id, got: tab.userContextId, space: SP._tabSpace(window, tab) === arguments[0] };
          SP.switchTo(window, SP.spaces[0].id);
          BrowserCommands.openTab();
          out.homeContainer = gBrowser.selectedTab.userContextId;
          return out;
        """, [r["workId"]])
        check("space bound to a container: new tabs open in it; other spaces unaffected", r["want"] == r["got"] and r["space"] and r["homeContainer"] == 0, str(r))

        # per-space skill
        enable("midnight", spaces={"Work": {"enabled": ["sunrise"]}})
        skill("sunrise", ["css"], chrome_css=":root { --skein-toolbar-bg: #ffe9c7; --skein-toolbar-fg: #3b2a10; --skein-field-bg: #fff7ea; --skein-field-fg: #2b1c05; }\n")
        st = status(b, "ok")
        home = navbar_bg(b)
        work_id = b.chrome(SP + "return SP.spaces.find(s => s.name === 'Work').id")
        b.chrome(SP + "SP.switchTo(window, arguments[0])", [work_id])
        work = navbar_bg(b)
        shot(b, "05-work-space")
        b.chrome(SP + "SP.switchTo(window, SP.spaces[0].id)")
        check("per-space skill set: Work space gets its own theme", home == themed_bg and work == "#ffe9c7" and navbar_bg(b) == themed_bg, f"{home} {work} {status(b)}")

        r = b.chrome(SP + """
          const ok = SP.deleteSpace(arguments[0]);
          return { ok, spaces: SP.spaces.length, hidden: gBrowser.tabs.filter(t => t.hidden).length, cannotDeleteLast: SP.deleteSpace(SP.spaces[0].id) === false };
        """, [work_id])
        check("deleting a space moves its tabs to the remaining space", r["ok"] and r["spaces"] == 1 and r["hidden"] == 0 and r["cannotDeleteLast"], str(r))

        # ------------------------------------------------------ privacy mode
        probe = Socks5Probe()
        probe.start()
        r = b.chrome_async(PV + """
          const [port, resolve] = arguments;
          PV.setProxy("127.0.0.1", port);
          const win = OpenBrowserWindow({ private: true });
          win.addEventListener("load", () => {
            const wait = () => (win.gBrowser && win.document.getElementById("skein-privacy-indicator") ? go() : win.setTimeout(wait, 100));
            const go = async () => {
              const browser = win.gBrowser.selectedBrowser;
              browser.fixupAndLoadURIString("http://skein-leak-test.invalid/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
              await new Promise(r => win.setTimeout(r, 4000));
              const { SkeinCustomization: C } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinCustomization.sys.mjs");
              resolve({
                indicator: win.document.getElementById("skein-privacy-indicator").getAttribute("value"),
                uri: browser.documentURI?.spec || "",
                skillSheet: !!C._windows.get(win)?.sheetURI,
                bg: win.getComputedStyle(win.document.documentElement).getPropertyValue("--toolbar-background-color").trim(),
                spacesWidgetButtons: win.document.querySelectorAll(".skein-space-button").length,
              });
              win.close();
            };
            wait();
          }, { once: true });
        """, [probe.port])
        check("privacy window: indicator says IP hidden", r["indicator"] == "Privacy: IP hidden", str(r))
        check("privacy window: skills are not applied", not r["skillSheet"] and r["bg"] != themed_bg, str(r))
        check("privacy window: request went to the proxy with the hostname (remote DNS)", ("domain", "skein-leak-test.invalid") in probe.requests, str(probe.requests))
        check("privacy window: proxy refusal shows an error page, no direct fallback", r["uri"].startswith(("about:neterror", "about:httpsonlyerror")), r["uri"])

        # Kill switch: proxy gone entirely.
        probe.sock.close()
        seen = len(probe.requests)
        r = b.chrome_async(PV + """
          const [resolve] = arguments;
          const win = OpenBrowserWindow({ private: true });
          win.addEventListener("load", () => {
            const wait = () => (win.gBrowser && win.document.getElementById("skein-privacy-indicator") ? go() : win.setTimeout(wait, 100));
            const go = async () => {
              const browser = win.gBrowser.selectedBrowser;
              browser.fixupAndLoadURIString("http://example.com/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
              await new Promise(r => win.setTimeout(r, 5000));
              resolve({ uri: browser.documentURI?.spec || "", title: browser.contentTitle });
              win.close();
            };
            wait();
          }, { once: true });
        """)
        check("kill switch: with the proxy down, a real site does not load", r["uri"].startswith(("about:neterror", "about:httpsonlyerror")) and "example" not in (r["title"] or "").lower(), str(r))

        r = b.chrome(PV + """
          PV.setProxy("", 0);
          return { proxy: PV.proxy, tor: !!PV.findTorBrowser() };
        """)
        check("clearing the proxy returns Privacy mode to Tor hand-off", r["proxy"] is None, str(r))

        # standard windows unaffected by the proxy
        r = b.chrome(PV + """
          PV.setProxy("127.0.0.1", 9);
          const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(Ci.nsIProtocolProxyService);
          const mk = priv => { const ch = NetUtil.newChannel({ uri: "http://example.com/", loadUsingSystemPrincipal: true }); ch.QueryInterface(Ci.nsIPrivateBrowsingChannel).setPrivate(priv); return ch; };
          const out = {};
          for (const priv of [false, true]) { PV.applyFilter(mk(priv), null, { onProxyFilterResult(pi) { out[priv] = pi ? pi.type + ":" + pi.host + ":" + pi.port + ":" + (pi.flags & 1) : null; } }); }
          PV.setProxy("", 0);
          return out;
        """)
        check("proxy filter: standard channels direct, private channels SOCKS with remote DNS", r.get("false") is None and r.get("true") == "socks:127.0.0.1:9:1", str(r))

    # ------------------------------------- spaces survive quit and restore
    prefs = {"browser.startup.page": 3}
    prof = os.path.join(TMP, "profile-restore")
    b = Browser(BINARY, prof, headless=not HEADED, env=env, prefs=prefs)
    b.chrome(SP + """
      const sys = { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() };
      gBrowser.selectedBrowser.fixupAndLoadURIString("about:robots", sys);
      gBrowser.addTrustedTab("about:license");
      const work = SP.createSpace("Work");
      SP.switchTo(window, work.id);
      gBrowser.selectedBrowser.fixupAndLoadURIString("about:logo", sys);
      gBrowser.addTrustedTab("about:mozilla");
    """)
    time.sleep(3)
    try:
        b.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception:
        pass
    b.proc.wait(timeout=30)
    with Browser(BINARY, prof, headless=not HEADED, env=env, prefs=prefs) as b:
        time.sleep(5)
        r = b.chrome(SP + """
          return { active: SP.activeSpaceName(window),
                   tabs: gBrowser.tabs.map(t => [t.linkedBrowser.currentURI.spec, SP.getSpace(SP._tabSpace(window, t)).name, t.hidden]) };
        """)
        want = [["about:robots", "Home", True], ["about:license", "Home", True], ["about:logo", "Work", False], ["about:mozilla", "Work", False]]
        check("spaces survive quit and session restore", r["active"] == "Work" and r["tabs"] == want, str(r))

    # ------------------------------------- nested folders survive a restart
    prof = os.path.join(TMP, "profile-folders")
    b = Browser(BINARY, prof, headless=not HEADED, env=env, prefs=prefs)
    b.chrome(SB_NEST + """
      const mk = (label, url) => { const t = gBrowser.addTrustedTab(url); return gBrowser.addTabGroup([t], { label }); };
      const top = mk("Top", "about:license"), mid = mk("Mid", "about:logo"), low = mk("Low", "about:mozilla");
      SB.setFolderParent(window, low, mid);
      SB.setFolderParent(window, mid, top);
    """)
    time.sleep(3)
    try:
        b.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception:
        pass
    b.proc.wait(timeout=30)
    with Browser(BINARY, prof, headless=not HEADED, env=env, prefs=prefs) as b:
        time.sleep(5)
        r = b.chrome(SB_NEST + """
          const by = l => gBrowser.tabGroups.find(g => g.label === l);
          return { groups: gBrowser.tabGroups.map(g => [g.label, SB.folderParent(window, g)?.label || null, Number(g.getAttribute("skein-folder-depth") || 0)]) };
        """)
        check("folders (4.5): nested folders survive quit and session restore", r["groups"] == [["Top", None, 0], ["Mid", "Top", 1], ["Low", "Mid", 2]], str(r))


    # ------------------------------------------------- first-run tour (12.5)
    prof_w = os.path.join(TMP, "profile-welcome")
    with Browser(BINARY, prof_w, headless=not HEADED, env=env, prefs={"skein.welcome.done": False}) as b:
        time.sleep(4)
        r = b.chrome_async("""
          const [resolve] = arguments;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          (async () => {
            const out = {};
            try {
            const ov = () => document.getElementById("skein-welcome");
            const page = () => ov()?.firstChild.contentWindow;
            for (let i = 0; i < 30 && !page()?.SkeinWelcomePage; i++) await sleep(100);
            out.shown = !!page()?.SkeinWelcomePage;
            const d = page().document;
            const card = d.getElementById("card").getBoundingClientRect();
            out.centred = Math.abs(card.left + card.width / 2 - page().innerWidth / 2) < 2 && card.top > 0 && card.bottom < page().innerHeight;
            out.focused = d.activeElement?.id === "next";
            out.active = [d.activeElement?.localName, d.activeElement?.id, document.activeElement?.localName, document.activeElement?.id, d.hasFocus()];
            const key = k => (d.activeElement || d.body).dispatchEvent(new (page().KeyboardEvent)("keydown", { key: k, bubbles: true }));
            d.getElementById("next").click(); await sleep(100);
            key("ArrowRight"); await sleep(100);
            out.step2 = page().SkeinWelcomePage.step === 2 && d.body.dataset.slide === "pins";
            key("ArrowLeft"); await sleep(100);
            out.back = page().SkeinWelcomePage.step === 1;
            page().SkeinWelcomePage.go(5); await sleep(100);
            out.last = d.getElementById("next").textContent === "Start browsing" && d.getElementById("skip").hidden;
            const vertical = Services.prefs.getBoolPref("sidebar.verticalTabs");
            d.querySelector(`.layouts [data-vertical="${!vertical}"]`).click(); await sleep(400);
            out.layout = Services.prefs.getBoolPref("sidebar.verticalTabs") === !vertical && d.querySelector(`.layouts [data-vertical="${!vertical}"]`).getAttribute("aria-checked") === "true";
            Services.prefs.setBoolPref("sidebar.verticalTabs", vertical); await sleep(400);
            out.stillOpen = !!ov();
            // The window behind is inert: nothing there can take focus.
            gURLBar.focus();
            out.inert = document.body.inert && d.activeElement?.id !== undefined && !gURLBar.focused;
            key("Escape"); await sleep(500);
            out.closed = !ov() && Services.prefs.getBoolPref("skein.welcome.done") && !document.body.inert;
            // Replay from about:skein, then the button skips it.
            const tab = gBrowser.selectedTab = gBrowser.addTrustedTab("about:skein");
            for (let i = 0; i < 40 && !tab.linkedBrowser.contentDocument?.getElementById("replay-tour"); i++) await sleep(100);
            tab.linkedBrowser.contentDocument.getElementById("replay-tour").click();
            for (let i = 0; i < 30 && !page()?.SkeinWelcomePage; i++) await sleep(100);
            out.replay = !!page()?.SkeinWelcomePage;
            page().document.body.click(); await sleep(500);
            out.skipped = !ov() && !document.body.inert;
            // A tour page that never loads cannot lock the window.
            window.SkeinWelcome.open();
            ov().querySelector("iframe").setAttribute("src", "about:blank");
            // The watchdog fires at 5s, then the card animates out.
            for (let i = 0; i < 80 && ov(); i++) await sleep(100);
            out.watchdog = !ov() && !document.body.inert;
            // Never over a private window; never again in a new window.
            const priv = OpenBrowserWindow({ private: true });
            await new Promise(r => priv.addEventListener("load", r, { once: true })); await sleep(1500);
            priv.SkeinWelcome?.open(); await sleep(300);
            out.notPrivate = !priv.document.getElementById("skein-welcome");
            priv.close();
            const w2 = OpenBrowserWindow();
            await new Promise(r => w2.addEventListener("load", r, { once: true })); await sleep(1500);
            out.once = !w2.document.getElementById("skein-welcome");
            w2.close();
            } catch (e) {
              out.error = String(e) + " " + e.stack;
            }
            resolve(out);
          })();
        """)
        check("tour: the first window opens with the tour, centred, focus on its button", r.get("shown") and r.get("centred") and r.get("focused"), str(r))
        check("tour: buttons and arrow keys step through; the last slide picks the tabs layout", r.get("step2") and r.get("back") and r.get("last") and r.get("layout") and r.get("stillOpen") and r.get("inert"), str(r))
        check("tour: Esc or a click outside closes it for good; about:skein replays it; a broken load never locks the window; never in private or later windows", r.get("closed") and r.get("replay") and r.get("skipped") and r.get("watchdog") and r.get("notPrivate") and r.get("once"), str(r))

    # Focus features (SkeinFocus.sys.mjs)
    prof2 = os.path.join(TMP, "profile-focus")
    with Browser(BINARY, prof2, headless=not HEADED, env=env) as b:
        time.sleep(4)
        r = b.chrome("return [document.getElementById('nav-bar').parentNode.id, document.documentElement.hasAttribute('skein-sidebar-toolbar')]")
        check("focus: navigation toolbar lives in the sidebar with vertical tabs", r == ["sidebar-container", True], str(r))
        b.chrome("document.getElementById('cmd_newNavigatorTabNoEvent').doCommand()")
        time.sleep(0.5)
        r = b.chrome("return [document.documentElement.hasAttribute('skein-newtab-mode'), gURLBar.focused, gURLBar.value, gBrowser.tabs.length]")
        check("focus: Ctrl+T floats the real address bar, empty, without opening a tab yet", r == [True, True, "", 1], str(r))
        b.chrome("gURLBar.value='about:robots'; gURLBar.handleCommand(new KeyboardEvent('keydown',{key:'Enter'}))")
        time.sleep(2)
        r = b.chrome("return gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec)")
        check("focus: floating bar opens what you typed (on the empty start page it replaces it)", r[-1] == "about:robots" and len(r) in (1, 2), str(r))
        b.chrome("for (const t of [...gBrowser.tabs]) gBrowser.removeTab(t, {animate: false});")
        time.sleep(2)
        r = b.chrome("return [[...Services.wm.getEnumerator('navigator:browser')].length, gBrowser.tabs.map(t => [t.linkedBrowser.currentURI.spec, t.hasAttribute('skein-empty')])]")
        check("focus: closing the last tab keeps the window and shows the empty page", r == [1, [["chrome://browser/content/skein/empty.html", True]]], str(r))
        b.chrome("BrowserCommands.openTab({url: 'about:mozilla'})")
        time.sleep(2)
        r = b.chrome("return gBrowser.tabs.map(t => [t.linkedBrowser.currentURI.spec, t.hasAttribute('skein-empty')])")
        check("focus: opening a tab from the empty page replaces the placeholder", r == [["about:mozilla", False]], str(r))
        b.chrome("document.getElementById('sidebar-button').doCommand()")
        time.sleep(0.3)
        r = b.chrome("return document.documentElement.hasAttribute('skein-sidebar-hidden')")
        b.chrome("document.getElementById('sidebar-button').doCommand()")
        check("focus: sidebar button slides the sidebar out", r is True, str(r))
        r = b.chrome("return navigator.userAgent")
        check("user agent reports Firefox so sites serve their full pages", "Firefox/" in r and "Skein" not in r, r)
        r = b.chrome("return ['sidebar-button', 'back-button', 'forward-button', 'stop-reload-button'].map(id => Math.round(document.getElementById(id)?.getBoundingClientRect().x ?? -1))")
        check("focus: sidebar toolbar shows sidebar, back, forward, reload in that order", r[0] >= 0 and r == sorted(r) and len(set(r)) == 4, str(r))
        r = b.chrome("return [...document.getElementById('widget-overflow-list').children].map(c => c.id)")
        check("focus: nothing (Spaces included) is pushed into the >> overflow menu", "skein-spaces-widget" not in r, str(r))
        b.chrome("Services.prefs.setBoolPref('skein.focus.sidebarHidden', true)")
        time.sleep(1.2)
        r = b.chrome("let e = document.getElementById('sidebar-container'), c = e.getBoundingClientRect(), u = gURLBar.getBoundingClientRect(); return [Math.round(e.hasAttribute('sidebar-positionend') ? c.left : c.right), u.right <= 8 || u.left >= innerWidth - 8 ? '0' : 'on screen', innerWidth]")
        b.chrome("Services.prefs.setBoolPref('skein.focus.sidebarHidden', false)")
        check("focus: show on hover slides the whole sidebar, address field included, off screen", (r[0] <= 8 or r[0] >= r[2] - 8) and r[1] == "0", str(r))
        # 12.6: the sidebar that shows on hover can be resized by its edge,
        # the way a person does it: reach the edge, slide along, drag.
        b.chrome("Services.prefs.setBoolPref('skein.focus.sidebarHidden', true)")
        time.sleep(1)
        def pointer(*steps):
            b.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": list(steps)}]})
        # Either side: the sidebar may sit at the window's end.
        side = b.chrome("return [document.documentElement.hasAttribute('skein-sidebar-end'), innerWidth]")
        end, W = side[0], side[1]
        edge, inside, step = (W - 1, W - 120, -10) if end else (0, 120, 10)
        pointer({"type": "pointerMove", "x": W // 2, "y": 400, "duration": 0}, {"type": "pointerMove", "x": edge, "y": 400, "duration": 100})
        time.sleep(0.8)
        g = b.chrome("const r = document.getElementById('skein-sidebar-resizer').getBoundingClientRect(), box = document.getElementById('sidebar-container').getBoundingClientRect(); return {x: Math.round(arguments[0] ? r.right - 2 : r.left + 2), w0: box.width, onScreen: box.left >= -1 && box.right <= innerWidth + 1, shown: getComputedStyle(document.getElementById('skein-sidebar-resizer')).display !== 'none'}", [end])
        pointer({"type": "pointerMove", "x": inside, "y": 400, "duration": 120}, {"type": "pointerMove", "x": g["x"], "y": 400, "duration": 120},
                {"type": "pointerDown", "button": 0}, *[{"type": "pointerMove", "x": g["x"] + i * step, "y": 400, "duration": 16} for i in range(1, 7)])
        held = b.chrome("return document.documentElement.hasAttribute('skein-sidebar-held')")
        pointer({"type": "pointerUp", "button": 0})
        time.sleep(0.5)
        onscreen = "const b = document.getElementById('sidebar-container').getBoundingClientRect(); return b.left >= -1 && b.right <= innerWidth + 1"
        stays = b.chrome(onscreen)
        pointer({"type": "pointerMove", "x": W // 2, "y": 400, "duration": 100})
        time.sleep(0.9)
        tucks = not b.chrome(onscreen)
        b.cmd("WebDriver:ReleaseActions", {})
        r = b.chrome_async("""
          const [w0, resolve] = arguments;
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          (async () => {
            const root = document.documentElement, box = document.getElementById("sidebar-container");
            const grip = document.getElementById("skein-sidebar-resizer");
            const out = { grew: Math.round(box.getBoundingClientRect().width - w0), released: !root.hasAttribute("skein-sidebar-held") && !root.hasAttribute("skein-resizing") };
            // Everything still fits the new width (12.3): the address field and footer end inside it.
            const b = box.getBoundingClientRect();
            out.fits = ["#urlbar", "#skein-sidebar-footer"].every(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.left >= b.left - 1 && r.right <= b.right + 1; });
            grip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
            await sleep(300);
            out.reset = Math.abs(box.getBoundingClientRect().width - w0) <= 2;
            Services.prefs.setBoolPref("skein.focus.compact", true);
            await sleep(800);
            out.noGripInCompact = getComputedStyle(grip).display === "none";
            Services.prefs.setBoolPref("skein.focus.compact", false);
            Services.prefs.setBoolPref("skein.focus.sidebarHidden", false);
            await sleep(800);
            resolve(out);
          })();
        """, [g["w0"]])
        r.update({"revealedAtEdge": g["onScreen"], "gripShown": g["shown"], "heldDuring": held, "end": end, "staysAfterRelease": stays, "tucksWhenAway": tucks})
        # Wayland reports a window leave at the last position seen inside, which
        # after a quick flick is well short of the top: heading up and leaving
        # near it still reveals the top bar; leaving on the way down does not.
        b.chrome("gBrowser.selectedTab = gBrowser.addTrustedTab('data:text/html,<body>page</body>')")
        time.sleep(1.5)
        tops = {}
        for name, x, y0, y1 in [("page", W // 2, 500, 60), ("sidebar", 120, 500, 40), ("down", W // 2, 200, 300)]:
            b.chrome("document.getElementById('skein-topbar').removeAttribute('revealed'); document.documentElement.removeAttribute('skein-edge-reveal')")
            pointer({"type": "pointerMove", "x": x, "y": y0, "duration": 0}, {"type": "pointerMove", "x": x, "y": y1, "duration": 150})
            time.sleep(0.2)
            b.chrome("document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { clientX: arguments[0], clientY: arguments[1] }))", [x, y1])
            time.sleep(0.5)
            tops[name] = b.chrome("return document.getElementById('skein-topbar').getBoundingClientRect().top > -2")
            b.chrome("document.documentElement.dispatchEvent(new MouseEvent('mouseenter', { clientX: arguments[0], clientY: 500 }))", [x])
            pointer({"type": "pointerMove", "x": x, "y": 500, "duration": 0})
            time.sleep(0.5)
        b.cmd("WebDriver:ReleaseActions", {})
        b.chrome("gBrowser.removeTab(gBrowser.selectedTab)")
        check("top bar: a quick flick out through the top reveals it, from over the page or the sidebar; leaving on the way down does not", tops["page"] and tops["sidebar"] and not tops["down"], str(tops))
        check("show on hover (12.6): reaching the edge reveals it, its inner edge resizes it (either side); it stays out while dragged and after release, then tucks away; contents fit; double-click resets; no grip in compact", r.get("revealedAtEdge") and r.get("staysAfterRelease") and r.get("tucksWhenAway") and r.get("fits") and r.get("gripShown") and abs(r.get("grew", 0) - 60) <= 2 and r.get("heldDuring") and r.get("released") and r.get("reset") and r.get("noGripInCompact"), str(r))
        # 12.1, 1.2, 5 in every layout: Downloads reachable, the top bar's
        # sidebar button only while the sidebar is hidden, the ∴ menu icon.
        probe = """
          const [resolve] = arguments;
          const vis = el => { if (!el) return "missing"; const r = el.getBoundingClientRect(), cs = getComputedStyle(el); if (cs.display === "none" || cs.visibility === "hidden" || r.width < 4 || r.height < 4) return "hidden"; const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit && (el === hit || el.contains(hit)) ? "visible" : "covered"; };
          const bar = document.getElementById("skein-topbar");
          bar.setAttribute("revealed", "");
          setTimeout(() => {
            const more = document.querySelector(".skein-footer-more");
            const icon = getComputedStyle(more.querySelector(".toolbarbutton-icon") || more).listStyleImage;
            const out = { downloads: vis(document.getElementById("downloads-button")), topToggle: vis(bar.querySelector(".skein-topbar-sidebar")), therefore: icon.includes("ui-therefore") };
            bar.removeAttribute("revealed");
            resolve(out);
          }, 500);
        """
        lay = {}
        for name, prefs_on in [("vertical", []), ("compact", ["skein.focus.compact"]), ("hover", ["skein.focus.sidebarHidden"])]:
            for p_ in prefs_on:
                b.chrome(f"Services.prefs.setBoolPref('{p_}', true)")
            time.sleep(1.2)
            lay[name] = b.chrome_async(probe)
            if name == "hover":
                lay["hoverPanel"] = b.chrome_async("""
                  const [resolve] = arguments;
                  DownloadsPanel.showPanel();
                  setTimeout(() => {
                    const p = document.getElementById("downloadsPanel"), btn = document.getElementById("downloads-button").getBoundingClientRect(), box = document.getElementById("sidebar-container").getBoundingClientRect();
                    const out = { open: p.state === "open", sidebarOut: box.left >= -1 && box.right <= innerWidth + 1, nearButton: Math.abs(p.getBoundingClientRect().top - btn.bottom) < 60 };
                    DownloadsPanel.hidePanel();
                    setTimeout(() => { const b2 = document.getElementById("sidebar-container").getBoundingClientRect(); out.tucked = b2.right <= 10 || b2.left >= innerWidth - 10; resolve(out); }, 900);
                  }, 900);
                """)
            for p_ in prefs_on:
                b.chrome(f"Services.prefs.setBoolPref('{p_}', false)")
        b.chrome("Services.prefs.setBoolPref('sidebar.verticalTabs', false)")
        time.sleep(1.5)
        lay["horizontal"] = b.chrome_async(probe)
        b.chrome("Services.prefs.setBoolPref('sidebar.verticalTabs', true)")
        time.sleep(1.2)
        shown = [lay[k]["downloads"] == "visible" for k in ("vertical", "compact", "horizontal")]
        check("downloads (12.1): the button is visible in vertical, compact and horizontal; with the sidebar hidden its panel brings the sidebar out, then it tucks away", all(shown) and lay["hoverPanel"]["open"] and lay["hoverPanel"]["sidebarOut"] and lay["hoverPanel"]["nearButton"] and lay["hoverPanel"]["tucked"], str(lay))
        check("top bar (1.2) and footer (5): the sidebar button shows only while the sidebar is hidden; the ⋯ button is the ∴ icon in every layout", lay["hover"]["topToggle"] == "visible" and all(lay[k]["topToggle"] != "visible" for k in ("vertical", "compact", "horizontal")) and all(lay[k]["therefore"] for k in ("vertical", "compact", "hover", "horizontal")), str(lay))
        # Bug report 2, 12.7: compact is an icon strip that stays on screen.
        b.chrome("Services.prefs.setBoolPref('skein.focus.compact', true)")
        time.sleep(1.2)
        r = b.chrome("""
          const c = document.getElementById('sidebar-container').getBoundingClientRect();
          const tab = gBrowser.selectedTab.querySelector('.tab-icon-stack').getBoundingClientRect();
          const header = document.querySelector('#skein-space-header .skein-space-header-dot').getBoundingClientRect();
          const label = getComputedStyle(gBrowser.selectedTab.querySelector('.tab-label-container')).display;
          return [Math.round(c.width), Math.round(c.left), Math.abs((tab.left + tab.right) / 2 - (c.left + c.right) / 2) <= 1.5, Math.abs((header.left + header.right) / 2 - (c.left + c.right) / 2) <= 1.5, label];""")
        b.chrome("Services.prefs.setBoolPref('skein.focus.compact', false)")
        check("compact: a 52px icon strip on screen, tab and header icons centred, no labels", r[0] == 52 and r[1] >= 0 and r[2] and r[3] and r[4] == "none", str(r))
        b.chrome("Services.prefs.setStringPref('sidebar.visibility', 'expand-on-hover')")
        time.sleep(1)
        r = b.chrome("return [Services.prefs.getStringPref('sidebar.visibility'), Services.prefs.getBoolPref('skein.focus.sidebarHidden'), gBrowser.tabContainer.hasAttribute('expanded'), Math.round(document.getElementById('sidebar-container').getBoundingClientRect().width) > 150, !document.documentElement.hasAttribute('sidebar-expand-on-hover')]")
        # Bug report 2, 9.1: the sidebar must come back expanded, not stuck as a
        # broken icon strip.
        check("sidebar (9.1): Firefox's expand-on-hover is switched off and the sidebar stays visible and expanded", r == ["always-show", False, True, True, True], str(r))
        b.chrome("Services.prefs.setBoolPref('skein.focus.sidebarHidden', true)")
        time.sleep(0.6)
        r = b.chrome("const c = document.getElementById('sidebar-container'); return [getComputedStyle(c, '::after').content, !!document.querySelector('#skein-topbar .skein-topbar-sidebar')]")
        b.chrome("document.querySelector('#skein-topbar .skein-topbar-sidebar').click()")
        time.sleep(0.4)
        r2 = b.chrome("return Services.prefs.getBoolPref('skein.focus.sidebarHidden')")
        check("sidebar: a hidden sidebar leaves a grip, and the top bar button brings it back", r[0] != "none" and r[1] and r2 is False, f"{r} {r2}")
        r = b.chrome("const t = gBrowser.selectedTab; return getComputedStyle(t.querySelector('.tab-close-button')).visibility")
        check("tabs: close button is hidden until hover", r == "hidden", r)
        r = b.chrome("const bar = document.getElementById('skein-topbar'); return [!!bar, Math.round(bar.getBoundingClientRect().bottom) <= 6, bar.querySelectorAll('button').length]")
        check("top bar: present, tucked away until hover, with sidebar and window buttons", r == [True, True, 4], str(r))
        b.chrome("const {SkeinFocus} = ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinFocus.sys.mjs'); gBrowser.addTrustedTab('about:robots'); SkeinFocus.toggleSplit(window)")
        time.sleep(1)
        r = b.chrome("return [!!gBrowser.selectedTab.splitview, gBrowser.tabpanels.hasAttribute('splitview')]")
        b.chrome("const {SkeinFocus} = ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinFocus.sys.mjs'); SkeinFocus.toggleSplit(window)")
        time.sleep(0.5)
        r2 = b.chrome("return !!gBrowser.selectedTab.splitview")
        check("split view: Ctrl+Alt+V splits the tab and separates it again", r == [True, True] and r2 is False, f"{r} {r2}")
        S = "const {SkeinSpaces} = ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinSpaces.sys.mjs');"
        r = b.chrome(S + """
          const P = Services.scriptSecurityManager.getSystemPrincipal();
          const home = SkeinSpaces.activeSpace(window).id;
          const ess = gBrowser.addTab('about:logo', {triggeringPrincipal: P}); SkeinSpaces.setEssential(window, [ess], true);
          const pin = gBrowser.addTab('about:robots', {triggeringPrincipal: P}); gBrowser.pinTab(pin);
          const other = SkeinSpaces.createSpace('Second');
          SkeinSpaces.switchTo(window, other.id);
          // Bug report 2, 3.4: a new space starts without anyone's Essentials.
          const essInOther = getComputedStyle(ess).display === 'none';
          const pinHiddenInOther = getComputedStyle(pin).display === 'none';
          // Selecting an Essential of another space brings its space.
          gBrowser.selectedTab = ess;
          const essDidNotSwitch = SkeinSpaces.activeSpace(window).id === home;
          SkeinSpaces.switchTo(window, home);
          const pinShownAtHome = getComputedStyle(pin).display !== 'none';
          // Closing a kept tab unloads it; it stays.
          gBrowser.selectedTab = pin;
          gBrowser.removeTab(pin, { isUserTriggered: true });
          const pinKept = pin.isConnected && !pin.closing && pin.pinned;
          SkeinSpaces.deleteSpace(other.id);
          gBrowser.unpinTab(pin); gBrowser.removeTab(pin);
          SkeinSpaces.setEssential(window, [ess], false); gBrowser.removeTab(ess);
          return [essInOther, essDidNotSwitch, pinHiddenInOther, pinShownAtHome, pinKept];""")
        check("spaces: Essentials and pins belong to their space (a new space has none); selecting one brings its space; closing a pin keeps it", r == [True, True, True, True, True], str(r))
        b.chrome("Services.prefs.setBoolPref('skein.ui.topSearchBar', true)")
        time.sleep(0.5)
        r = b.chrome("return document.getElementById('nav-bar').parentNode.id")
        b.chrome("Services.prefs.setBoolPref('skein.ui.topSearchBar', false)")
        check("focus: skein.ui.topSearchBar puts the address bar back on top", r == "navigator-toolbox", str(r))
        import http.server, threading
        www = os.path.join(TMP, "www"); os.makedirs(www, exist_ok=True)
        open(os.path.join(www, "index.html"), "w").write('<a id="l" href="/two.html" style="display:block;font-size:40px">Link</a>')
        open(os.path.join(www, "two.html"), "w").write("<h1>two</h1>")
        handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=www, **k)
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        port = httpd.server_address[1]
        b.chrome(f"gBrowser.selectedTab = gBrowser.addTab('http://127.0.0.1:{port}/', {{triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()}})")
        time.sleep(2)
        b.chrome("""const r = gBrowser.selectedBrowser.getBoundingClientRect(); const x = r.left + 30, y = r.top + 30;
          const o = {isDOMEventSynthesized: false, isAsyncEnabled: true};
          window.synthesizeMouseEvent('mousemove', x, y, {}, o);
          window.synthesizeMouseEvent('mousedown', x, y, {button: 0, clickCount: 1, modifiers: Event.ALT_MASK}, o);
          window.synthesizeMouseEvent('mouseup', x, y, {button: 0, clickCount: 1, modifiers: Event.ALT_MASK}, o);""")
        time.sleep(2)
        r = b.chrome("return [document.documentElement.hasAttribute('skein-glance-open'), gBrowser.selectedBrowser.currentURI.spec.endsWith('/two.html')]")
        check("glance: Alt+click on a web link opens it in Glance", r == [True, True], str(r))
        b.chrome("ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinFocus.sys.mjs').SkeinFocus.closeGlance(window)")
        httpd.shutdown()
        G = "const {SkeinFocus} = ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinFocus.sys.mjs'); const sys = Services.scriptSecurityManager.getSystemPrincipal();"
        before = b.chrome("return gBrowser.tabs.length")
        b.chrome(G + "SkeinFocus.openGlance(window, 'about:robots', sys)")
        time.sleep(2)
        r1 = b.chrome("return [document.documentElement.hasAttribute('skein-glance-open'), gBrowser.selectedBrowser.currentURI.spec, !!document.getElementById('skein-context-glance')]")
        b.chrome(G + "SkeinFocus.closeGlance(window)")
        time.sleep(1)
        r2 = b.chrome("return [document.documentElement.hasAttribute('skein-glance-open'), gBrowser.tabs.length]")
        check("focus: Glance opens a link in a floating card and Esc/Close returns", r1 == [True, "about:robots", True] and r2 == [False, before], str([r1, r2]))
        r = b.chrome("return Services.prefs.getBoolPref('browser.ctrlTab.sortByRecentlyUsed')")
        check("focus: Ctrl+Tab uses recently-used order", r is True, str(r))

        # ------------------------------------------- bug report regressions
        r = b.chrome("""
          const h = document.getElementById("skein-space-header"), r = h.getBoundingClientRect();
          let hits = 0, total = 0, pointer = 0;
          // Inside the rounded outline: the corners are not part of the control.
          for (let y = r.top + 4; y < r.bottom - 3; y += 4) for (let x = r.left + 5; x < r.right - 4; x += 8) {
            total++; const e = document.elementFromPoint(x, y);
            if (h.contains(e)) { hits++; if (getComputedStyle(e).cursor === "pointer") pointer++; }
          }
          return [hits, total, pointer];""")
        check("space header: the whole control is clickable and shows the hand cursor", r[0] == r[1] and r[2] == r[1], str(r))
        r = b.chrome_async("""
          const [resolve] = arguments;
          const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
          SkeinSpaces._openMoreMenu(window, document.querySelector(".skein-footer-more"));
          setTimeout(() => {
            const m = document.getElementById("skein-more-menu");
            const ids = [...m.querySelectorAll("menuitem")].filter(i => !i.hidden).map(i => i.id);
            const mx = m.screenX - window.mozInnerScreenX, my = m.screenY - window.mozInnerScreenY;
            const btn = document.querySelector(".skein-footer-more").getBoundingClientRect();
            // Opens upward from the button: its bottom edge just above it.
            const mb = my + m.getOuterScreenRect().height;
            const out = { open: m.state === "open", ids, bottomLeft: Math.abs(mx - btn.left) < 120 && my >= 0 && mb <= btn.top + 4 && mb >= btn.top - 48, at: [mx, my, mb, btn.left, btn.top],
              oldButtons: !!document.querySelector(".skein-home-button, .skein-notes-button, .skein-shortcuts-button") };
            m.hidePopup();
            resolve(out);
          }, 400);""")
        check("footer: one ⋯ button opens Home, Notes, Focus, Shortcuts, Private browsing at the bottom left", r["open"] and not r["oldButtons"] and r["bottomLeft"] and all(i in r["ids"] for i in ["skein-more-home", "skein-more-notes", "skein-more-focus", "skein-more-shortcuts", "skein-more-private"]), str(r))
        r = b.chrome("return [Services.prefs.getBoolPref('browser.privateWindowSeparation.enabled'), Services.prefs.getBoolPref('skein.ui.topBarPinned')]")
        check("branding: one application; private browsing is a toggle, not a second app", r == [False, False], str(r))
        r = b.chrome_async("""
          const [resolve] = arguments;
          document.getElementById("cmd_newNavigatorTab").doCommand();
          setTimeout(() => {
            const box = document.getElementById("skein-newtab-actions");
            const n = box.querySelector("[data-action=notes]").getBoundingClientRect();
            const out = { mode: document.documentElement.hasAttribute("skein-newtab-mode"), focused: document.activeElement === gURLBar.inputField,
              actions: [...box.querySelectorAll(".skein-nta-action:not([hidden])")].map(b => b.dataset.action), hints: box.querySelectorAll(".skein-nta-hint").length,
              clickable: document.elementFromPoint(n.left + n.width / 2, n.top + n.height / 2)?.closest?.(".skein-nta-action")?.dataset.action === "notes" };
            gURLBar.inputField.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            setTimeout(() => { out.closed = !document.documentElement.hasAttribute("skein-newtab-mode") && !box.matches(":popover-open"); resolve(out); }, 300);
          }, 700);""")
        check("new tab: one focused bar with quick actions and key hints; Esc closes it", r["mode"] and r["focused"] and len(r["actions"]) >= 5 and r["hints"] == 4 and r["clickable"] and r["closed"], str(r))
        r = b.chrome_async(SP + """
          const [resolve] = arguments;
          const before = SP.spaces.length;
          SP.openEditor(window, null);
          setTimeout(() => {
            const st = window.SkeinSpaceEditorState;
            const name = document.querySelector(".skein-se-name");
            name.value = "Editor made"; name.dispatchEvent(new Event("input"));
            document.querySelector('.skein-se-icon[aria-label="flask conical"]')?.click();
            document.querySelector('.skein-se-swatch[aria-label="violet"]')?.click();
            [...document.querySelectorAll(".skein-se-segmented > button")].find(b => b.textContent == "Vivid")?.click();
            const icons = document.querySelectorAll(".skein-se-icon").length, swatches = document.querySelectorAll(".skein-se-swatch").length;
            st.submit();
            setTimeout(() => {
              const s = SP.spaces.find(x => x.name === "Editor made");
              const out = { icons, swatches, created: SP.spaces.length === before + 1, icon: s?.icon, color: s?.color, theme: s?.theme?.style,
                closed: !document.documentElement.hasAttribute("skein-editor-open"), rootTheme: document.documentElement.getAttribute("skein-theme") };
              if (s) { SP.switchTo(window, SP.spaces[0].id); SP.deleteSpace(s.id); }
              resolve(out);
            }, 400);
          }, 500);""")
        check("spaces: the editor makes a space with an icon, colour and theme", r["created"] and r["icons"] > 100 and r["swatches"] >= 28 and r["icon"] == "flask-conical" and r["color"] == "violet" and r["theme"] == "vivid" and r["closed"], str(r))
        r = b.chrome_async(SP + """
          const [resolve] = arguments;
          try {
            SP.openEditor(window, null);
            setTimeout(() => {
              const form = document.querySelector(".skein-se-new-container");
              document.querySelector(".skein-se-chip.add").click();
              const name = form.querySelector("input[type=text]"), search = form.querySelector(".skein-se-search");
              name.value = "Travel test";
              search.value = "plane"; search.dispatchEvent(new Event("input"));
              const results = form.querySelectorAll(".skein-se-nc-icons.more .skein-se-icon").length;
              form.querySelector('.skein-se-nc-icons.more .skein-se-icon[aria-label="plane"]').click();
              const searchH = search.getBoundingClientRect().height;
              form.querySelector(".skein-se-primary").click();
              const id = ContextualIdentityService.getPublicIdentities().find(i => i.name === "Travel test");
              const chip = [...document.querySelectorAll(".skein-se-chip.container")].find(c => c.textContent.includes("Travel test"));
              const probe = document.createXULElement("box");
              probe.className = "identity-icon-" + id?.icon;
              document.documentElement.append(probe);
              const out = { icon: id?.icon, results, searchH, url: ContextualIdentityService.getContainerIconURL(id?.icon), builtinUrl: ContextualIdentityService.getContainerIconURL("fingerprint"),
                badUrl: ContextualIdentityService.getContainerIconURL("skein-../x"), chip: chip?.querySelector(".skein-se-chip-icon")?.style.backgroundImage,
                cls: getComputedStyle(probe).getPropertyValue("--identity-icon"), selected: chip?.getAttribute("aria-checked") };
              probe.remove();
              const { SkeinSpaceEditor } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaceEditor.sys.mjs");
              SkeinSpaceEditor.close(window, { restoreFocus: false });
              if (id) ContextualIdentityService.remove(id.userContextId);
              resolve(out);
            }, 500);
          } catch (e) { resolve({ error: String(e) }); }""")
        icon_url = "chrome://browser/content/skein/icons/plane.svg"
        check("containers (3.5): a new container can take any of the 388 Skein icons, found by search; Firefox's menus and the editor show it", r.get("icon") == "skein-plane" and r["url"] == icon_url and icon_url in r["cls"] and icon_url in (r["chip"] or "") and r["builtinUrl"].startswith("resource://usercontext-content/") and r["badUrl"] is None and 0 < r["results"] <= 24 and r["searchH"] >= 30 and r["selected"] == "true", str(r))

        # ------------------------- sidebar address field, Firefox's own panels
        r = b.chrome("""
          const full = "https://www.example.com/some/path?q=1";
          gURLBar.blur(); gBrowser.selectedBrowser.focus();
          const rest = gURLBar._trimValue(full);
          gURLBar.focus();
          const editing = gURLBar._trimValue(full);
          gURLBar.blur(); gBrowser.selectedBrowser.focus();
          const copy = document.getElementById("skein-copy-url-button");
          const u = gURLBar.getBoundingClientRect(), side = document.getElementById("sidebar-container").getBoundingClientRect();
          return { rest, editing, copy: !!copy, inSidebar: u.left >= side.left && u.right <= side.right && u.height >= 30 };""")
        check("sidebar: the address field sits in the sidebar showing only the site, the whole address while editing", r["rest"] == "example.com" and r["editing"].startswith("www.example.com/some/path") and r["copy"] and r["inSidebar"], str(r))
        r = b.chrome("""
          return { menubar: getComputedStyle(document.getElementById("toolbar-menubar")).display,
            altKey: Services.prefs.getBoolPref("ui.key.menuAccessKeyFocuses"),
            foldKey: document.getElementById("toggleSidebarKb")?.getAttribute("disabled") };""")
        check("shortcuts: Alt never brings up Firefox's menu bar, Ctrl+Alt+Z no longer folds the sidebar", r["menubar"] == "none" and r["altKey"] is False and r["foldKey"] == "true", str(r))
        r = b.chrome_async("""
          const [resolve] = arguments;
          const box = () => { const e = document.getElementById("sidebar-box"), c = getComputedStyle(e), r = e.getBoundingClientRect(); return { radius: parseFloat(c.borderTopLeftRadius), shadow: c.boxShadow !== "none", top: Math.round(r.top) }; };
          SidebarController.show("viewBookmarksSidebar").then(() => setTimeout(() => {
            const panel = box(); SidebarController.hide();
            const bar = document.getElementById("PersonalToolbar");
            setToolbarVisibility(bar, true, false);
            setTimeout(() => {
              const r = e => e.getBoundingClientRect();
              const b = r(bar), card = r(document.getElementById("tabbrowser-tabbox")), side = r(document.getElementById("sidebar-container"));
              const hit = document.elementFromPoint(b.left + 40, b.top + b.height / 2);
              const out = { panel, barLeft: Math.round(b.left), cardLeft: Math.round(card.left), barBottom: Math.round(b.bottom), cardTop: Math.round(card.top), sideTop: Math.round(side.top), hitBar: bar.contains(hit) };
              setToolbarVisibility(bar, false, false);
              setTimeout(() => { out.cardBack = Math.round(r(document.getElementById("tabbrowser-tabbox")).top); resolve(out); }, 500);
            }, 600);
          }, 400));""")
        check("Ctrl+B/Ctrl+H open as a card beside the page; Ctrl+Shift+B puts the bookmarks bar above the page, not across the window", r["panel"]["radius"] > 0 and r["panel"]["shadow"] and r["panel"]["top"] >= 4 and r["barLeft"] == r["cardLeft"] and r["cardTop"] > r["barBottom"] and r["sideTop"] == 0 and r["hitBar"] and r["cardBack"] <= 12, str(r))
        r = b.chrome_async("""
          const [resolve] = arguments;
          const SP = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs").SkeinSpaces;
          const open = n => gBrowser.addTab("data:text/html,<title>" + n + "</title>", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          const e1 = open("E1"), e2 = open("E2"), p1 = open("P1");
          SP.setEssential(window, [e1, e2], true); gBrowser.pinTab(p1);
          setTimeout(() => {
            const out = { p1Pin: p1.pinned && !SP.isEssential(p1) };
            gBrowser.removeTabs([e2]);
            out.bulkCloseKeeps = e2.isConnected && SP.isEssential(e2);
            gBrowser.moveTabTo(p1, { tabIndex: 0 });
            setTimeout(() => {
              out.pinDroppedOnTiles = SP.isEssential(p1);
              const p2 = open("P2"); gBrowser.pinTab(p2);
              setTimeout(() => {
                gBrowser.moveTabTo(e1, { tabIndex: p2._tPos });
                setTimeout(() => {
                  out.essDroppedOnPins = e1.pinned && !SP.isEssential(e1) && e1.checkVisibility();
                  for (const t of [e1, e2, p1, p2]) { if (SP.isEssential(t)) SP.setEssential(window, [t], false); else if (t.pinned) gBrowser.unpinTab(t); }
                  for (const t of [e1, e2, p1, p2]) gBrowser.removeTab(t, { animate: false });
                  resolve(out);
                }, 300);
              }, 300);
            }, 300);
          }, 300);""")
        check("essentials: bulk close keeps them; dropping a pin among the tiles makes it an Essential, and an Essential among the pins makes it a pin", r["p1Pin"] and r["bulkCloseKeeps"] and r["pinDroppedOnTiles"] and r["essDroppedOnPins"], str(r))

        # ------------------- bug report 2, section 4: Essentials, pins, drops
        r = b.chrome(SP + """
          return (async () => {
            const P = Services.scriptSecurityManager.getSystemPrincipal();
            const wait = ms => new Promise(res => setTimeout(res, ms));
            const R = el => el.getBoundingClientRect();
            const e1 = gBrowser.addTab("about:logo", { triggeringPrincipal: P });
            const e2 = gBrowser.addTab("about:robots", { triggeringPrincipal: P });
            const p1 = gBrowser.addTab("about:mozilla", { triggeringPrincipal: P });
            const t1 = gBrowser.addTab("about:license", { triggeringPrincipal: P });
            SP.setEssential(window, [e1, e2], true);
            gBrowser.pinTab(p1);
            gBrowser.selectedTab = t1;
            await wait(500);
            const out = {};
            // 4.1: the Essentials frame is measured around the tiles; the first
            // pin carries the Pins divider, below the frame.
            const pinned = document.getElementById("pinned-tabs-container");
            const frameH = parseFloat(pinned.style.getPropertyValue("--skein-ess-frame-h"));
            out.frame = frameH >= R(e1).height - 1 && document.documentElement.hasAttribute("skein-has-essentials");
            out.divider = p1.hasAttribute("skein-first-pin") && getComputedStyle(p1.querySelector(".tab-stack"), "::before").content === '"Pins"' && R(p1).top - R(e1).bottom >= 20;
            // 4.2: a filled pin at the end of the row; it unpins, the outline pins back.
            const pin = p1.querySelector(".skein-pin-button");
            out.pinShown = !!pin && getComputedStyle(pin).display !== "none" && getComputedStyle(pin).listStyleImage.includes("ui-pin-filled");
            pin.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
            await wait(200);
            out.unpinned = !p1.pinned && p1.hasAttribute("skein-just-unpinned") && getComputedStyle(pin).listStyleImage.includes("ui-pin.svg");
            pin.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
            await wait(200);
            out.repinned = p1.pinned && !SP.isEssential(p1);
            // 4.2: the X on a pin unloads it and keeps it.
            gBrowser.selectedTab = p1;
            gBrowser.removeTab(p1, { isUserTriggered: true });
            await wait(300);
            out.closeKeeps = p1.isConnected && p1.pinned && !p1.selected;
            // 4.4: an unloaded Essential only dims slightly.
            gBrowser.discardBrowser(e2, true);
            await wait(1200);
            const icon = getComputedStyle(e2.querySelector(".tab-icon-image"));
            out.dimSlight = parseFloat(icon.opacity) >= 0.6 && !icon.filter.includes("grayscale(1)") && !icon.filter.includes("grayscale(100%)");
            // 4.1: drop zones while a tab is dragged.
            const dt = new DataTransfer();
            dt.mozSetDataAt("application/x-moz-tabbrowser-tab", t1, 0);
            document.documentElement.setAttribute("skein-dragging-tab", "tab");
            const zones = document.getElementById("skein-drop-zones");
            out.zonesShown = getComputedStyle(zones).display !== "none" && zones.children.length === 2;
            const ezone = zones.querySelector("[data-zone=essentials]");
            const over = new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true });
            ezone.dispatchEvent(over);
            ezone.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
            await wait(200);
            out.droppedEssential = over.defaultPrevented && SP.isEssential(t1) && !document.documentElement.hasAttribute("skein-dragging-tab");
            // 3.4: Copy to Space makes the same kind in the other space; the
            // new space has no Essentials of its own until then.
            const home = SP.activeSpace(window).id;
            const other = SP.createSpace("Copy target");
            const copy = SP.copyKeptToSpace(window, e1, other.id);
            await wait(200);
            out.copy = !!copy && SP.isEssential(copy) && SP._tabSpace(window, copy) === other.id && SP._tabSpace(window, e1) === home && copy.hasAttribute("skein-space-hidden");
            SP.switchTo(window, other.id);
            await wait(200);
            out.otherSees = getComputedStyle(copy).display !== "none" && getComputedStyle(e1).display === "none" && getComputedStyle(e2).display === "none";
            SP.switchTo(window, home);
            SP.deleteSpace(other.id);
            for (const t of [e1, e2, p1, t1, copy]) { if (!t.isConnected) continue; if (SP.isEssential(t)) SP.setEssential(window, [t], false); else if (t.pinned) gBrowser.unpinTab(t); gBrowser.removeTab(t, { animate: false }); }
            return out;
          })();
        """)
        check("essentials (4.1): framed section, then a Pins divider below a clear gap", r["frame"] and r["divider"], str(r))
        check("pins (4.2): a filled pin unpins, the outlined pin pins back, the X unloads and keeps the pin", r["pinShown"] and r["unpinned"] and r["repinned"] and r["closeKeeps"], str(r))
        check("essentials (4.4): an unloaded Essential only dims slightly", r["dimSlight"], str(r))
        check("drag (4.1): drop zones show while a tab is dragged; dropping on Essentials makes it one", r["zonesShown"] and r["droppedEssential"], str(r))
        check("spaces (3.4): Copy to Space keeps the kind and only the target space shows the copy", r["copy"] and r["otherSees"], str(r))
        # 4.6: a dragged Essential keeps its tile size through Firefox's own drag.
        r = b.chrome("""
          const { SkeinSpaces: SP } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
          const wait = ms => new Promise(r => setTimeout(r, ms));
          return (async () => {
            const made = ["about:robots", "about:license", "about:logo"].map(u => gBrowser.addTrustedTab(u));
            await wait(600);
            SP.setEssential(window, made, true);
            await wait(600);
            const tile = made[1], r0 = tile.getBoundingClientRect();
            const dt = new DataTransfer();
            const ev = (type, target, x, y) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y, screenX: x + window.screenX, screenY: y + window.screenY }));
            ev("dragstart", tile, r0.left + 10, r0.top + 10);
            const sizes = [];
            for (let i = 1; i <= 8; i++) {
              ev("dragover", gBrowser.tabContainer, r0.left + 10 + i * 20, r0.top + 10 + i * 6);
              await wait(30);
              const b = tile.getBoundingClientRect();
              sizes.push([Math.round(b.width), Math.round(b.height)]);
            }
            const out = { moving: gBrowser.tabContainer.hasAttribute("movingtab"), w0: Math.round(r0.width), h0: Math.round(r0.height), sizes };
            ev("dragend", tile, r0.left, r0.top);
            await wait(300);
            out.after = Math.round(tile.getBoundingClientRect().width);
            SP.setEssential(window, made, false);
            for (const t of made) gBrowser.removeTab(t, { animate: false });
            out.ok = out.moving && sizes.every(([w, h]) => Math.abs(w - out.w0) <= 1 && Math.abs(h - out.h0) <= 1) && Math.abs(out.after - out.w0) <= 1;
            return out;
          })();
        """)
        check("essentials (4.6): a dragged Essential keeps its tile size the whole way", r["ok"], str(r))
        r = b.chrome(SP + """
          return (async () => {
            const P = Services.scriptSecurityManager.getSystemPrincipal();
            const wait = ms => new Promise(res => setTimeout(res, ms));
            const e1 = gBrowser.addTab("about:logo", { triggeringPrincipal: P });
            SP.setEssential(window, [e1], true);
            Services.prefs.setBoolPref("skein.focus.compact", true);
            await wait(900);
            const btn = document.getElementById("skein-essentials-button");
            const out = { button: getComputedStyle(btn).display !== "none", tilesHidden: getComputedStyle(e1).display === "none" };
            btn.click();
            await wait(600);
            const panel = document.getElementById("skein-essentials-panel");
            out.panel = panel.state === "open" && panel.querySelectorAll(".skein-ess-tile").length === 1;
            panel.querySelector(".skein-ess-tile").click();
            await wait(300);
            out.selects = gBrowser.selectedTab === e1 && panel.state !== "open";
            Services.prefs.setBoolPref("skein.focus.compact", false);
            // 12.8 horizontal: the strip with the Essentials button and pins.
            Services.prefs.setBoolPref("sidebar.verticalTabs", false);
            await wait(900);
            document.getElementById("sidebar-button").doCommand();
            await wait(600);
            const strip = document.getElementById("skein-strip");
            out.strip = Services.prefs.getBoolPref("skein.ui.horizontalStrip") && getComputedStyle(strip).display !== "none" && getComputedStyle(strip.querySelector(".skein-essentials-button")).display !== "none";
            out.noTopbar = getComputedStyle(document.getElementById("skein-topbar")).display === "none";
            document.getElementById("sidebar-button").doCommand();
            Services.prefs.setBoolPref("sidebar.verticalTabs", true);
            await wait(900);
            SP.setEssential(window, [e1], false); gBrowser.removeTab(e1, { animate: false });
            return out;
          })();
        """)
        check("compact (12.8): Essentials fold into the grid button; its panel lists them and selects one", r["button"] and r["tilesHidden"] and r["panel"] and r["selects"], str(r))
        check("horizontal (2, 12.8): no hover top bar; the sidebar button opens the strip with the Essentials button", r["strip"] and r["noTopbar"], str(r))

        # ------------------------------------------- folders (bug report 2, 4.5)
        r = b.chrome_async("""
          const [resolve] = arguments;
          const wait = ms => new Promise(r => setTimeout(r, ms));
          (async () => {
            const { SkeinSidebar } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSidebar.sys.mjs");
            const t = gBrowser.addTrustedTab("about:robots");
            gBrowser.selectedTab = t;
            await wait(200);
            // Ctrl+Alt+F: the current tab goes into a new folder; the name and colour panel opens.
            window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", key: "f", ctrlKey: true, altKey: true, bubbles: true }));
            await wait(600);
            const group = t.group;
            const out = { created: !!group, panel: gBrowser.tabGroupMenu.panel.state };
            gBrowser.tabGroupMenu.panel.hidePopup();
            await wait(300);
            group.label = "Research";
            const label = group.querySelector(".tab-group-label");
            out.icon = getComputedStyle(label).backgroundImage.includes("folder-open.svg");
            out.fullRow = Math.round(label.getBoundingClientRect().width) >= 200;
            group.collapsed = true;
            out.closedIcon = getComputedStyle(label).backgroundImage.includes("folder.svg") && !getComputedStyle(label).backgroundImage.includes("folder-open");
            group.collapsed = false;
            label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, button: 0 }));
            await wait(600);
            out.rename = gBrowser.tabGroupMenu.panel.state;
            gBrowser.tabGroupMenu.panel.hidePopup();
            await wait(300);
            // Another tab dragged in: Firefox's own move into a group.
            const u = gBrowser.addTrustedTab("about:mozilla");
            gBrowser.moveTabToExistingGroup ? gBrowser.moveTabToExistingGroup(u, group) : group.addTabs([u]);
            out.added = u.group === group;
            gBrowser.removeTabGroup(group);
            await wait(300);
            resolve(out);
          })();
        """)
        check("folders (4.5): New folder (Ctrl+Alt+F) puts the tab in a folder and asks its name; double-click renames", r["created"] and r["panel"] == "open" and r["rename"] == "open" and r["added"], str(r))
        check("folders (4.5): a folder is a full row with a folder icon in its colour, closed while collapsed", r["icon"] and r["fullRow"] and r["closedIcon"], str(r))
        r = b.chrome_async(SB_NEST + """
          const [resolve] = arguments;
          const wait = ms => new Promise(res => setTimeout(res, ms));
          (async () => {
            const out = {};
            try {
              const mk = (label, color) => { const t = gBrowser.addTrustedTab("about:robots"); return gBrowser.addTabGroup([t], { label, color }); };
              const work = mk("N-Work", "blue"), research = mk("N-Research", "green"), papers = mk("N-Papers", "orange"), misc = mk("N-Misc", "red");
              await wait(300);
              const depth = g => Number(g.getAttribute("skein-folder-depth") || 0);
              const order = () => [...gBrowser.tabContainer.arrowScrollbox.children].filter(e => e.localName === "tab-group" && e.label.startsWith("N-")).map(g => g.label.slice(2));
              const x = g => Math.round(g.querySelector(".tab-group-label").getBoundingClientRect().left);
              // From the folder panel: Move into folder, then New subfolder.
              gBrowser.tabGroupMenu.openEditModal(research);
              await wait(500);
              document.getElementById("skeinFolder_moveInto").doCommand();
              await wait(300);
              const menu = document.getElementById("skein-folder-move-menu");
              out.choices = [...menu.children].map(i => i.label.trim()).filter(l => l.startsWith("N-"));
              [...menu.children].find(i => i.label.includes("N-Work")).doCommand();
              menu.hidePopup();
              await wait(300);
              out.panelClosed = gBrowser.tabGroupMenu.panel.state === "closed";
              out.intoWork = SB.folderParent(window, research) === work;
              out.nestPapers = SB.setFolderParent(window, papers, research);
              await wait(200);
              out.order = order();
              out.depths = [work, research, papers].map(depth);
              out.steps = [x(research) - x(work), x(papers) - x(research)];
              out.cycleRefused = !SB.setFolderParent(window, work, papers);
              gBrowser.tabGroupMenu.openEditModal(papers);
              await wait(500);
              document.getElementById("skeinFolder_newSubfolder").doCommand();
              await wait(800);
              const sub = gBrowser.selectedTab.group;
              out.subInPapers = !!sub && SB.folderParent(window, sub) === papers && depth(sub) === 3;
              gBrowser.tabGroupMenu.panel.hidePopup();
              await wait(300);
              sub.label = "N-Sub";
              out.depthCap = !SB.setFolderParent(window, misc, sub);
              // Collapsing a folder hides everything inside it.
              work.collapsed = true;
              await wait(300);
              out.collapsedHides = [research, papers].every(g => getComputedStyle(g.querySelector(".tab-group-label-container")).display === "none" || g.hasAttribute("skein-folder-hidden"));
              work.collapsed = false;
              await wait(300);
              out.expandedShows = [research, papers].every(g => !g.hasAttribute("skein-folder-hidden"));
              // Moving a folder brings its subfolders along.
              gBrowser.moveTabAfter(work, misc);
              await wait(300);
              out.movedTogether = order().join() === "Misc,Work,Research,Papers,Sub";
              // A folder dropped between a folder and its first subfolder joins it; dropped among top-level tabs it leaves.
              gBrowser.moveTabBefore(misc, research);
              await wait(300);
              out.landedIn = SB.folderParent(window, misc) === work;
              const loose = [gBrowser.addTrustedTab("about:license"), gBrowser.addTrustedTab("about:license")];
              await wait(200);
              gBrowser.moveTabBefore(misc, loose[1]);
              await wait(300);
              out.landedOut = SB.folderParent(window, misc) === null;
              // Dragged to just after a block, the pointer's indent picks the level.
              const lx = g => g.querySelector(".tab-group-label-container").getBoundingClientRect().left;
              window._skeinFolderDrag = { x: lx(research) + 20, t: Date.now() };
              gBrowser.moveTabAfter(misc, sub);
              await wait(300);
              out.dragDeep = SB.folderParent(window, misc) === research;
              // Same spot (after Sub's block), pointer at the top level's indent.
              window._skeinFolderDrag = { x: lx(work) + 2, t: Date.now() };
              SB._folderLanded(window, misc);
              await wait(300);
              out.dragTop = SB.folderParent(window, misc) === null;
              window._skeinFolderDrag = null;
              loose.forEach(t => gBrowser.removeTab(t));
              // Removing a folder moves its subfolders up a level.
              gBrowser.removeTabGroup(research);
              await wait(400);
              out.promoted = SB.folderParent(window, papers) === work && depth(papers) === 1;
              out.saved = JSON.parse(SessionStore.getCustomWindowValue(window, "skein-folder-parents") || "{}")[papers.id] === work.id;
            } catch (e) { out.error = String(e) + e.stack; }
            for (const g of [...gBrowser.tabGroups].filter(g => g.label.startsWith("N-"))) gBrowser.removeTabGroup(g);
            await wait(300);
            resolve(out);
          })();
        """)
        check("folders (4.5): folders nest from the folder menu (Move into folder, New subfolder), each level steps in, no cycles, at most 4 deep", r.get("intoWork") and r["panelClosed"] and "N-Work" in r["choices"] and r["nestPapers"] and r["order"] == ["Work", "Research", "Papers", "Misc"] and r["depths"] == [0, 1, 2] and r["steps"] == [14, 14] and r["cycleRefused"] and r["subInPapers"] and r["depthCap"], str(r))
        check("folders (4.5): collapsing hides subfolders; a moved folder takes its subfolders; where a folder lands decides its parent; removing one lifts its subfolders; saved with the session", r.get("collapsedHides") and r["expandedShows"] and r["movedTogether"] and r["landedIn"] and r["landedOut"] and r["dragDeep"] and r["dragTop"] and r["promoted"] and r["saved"], str(r))
        # Firefox's own drag and drop, driven with drag events: with New Tab
        # above the tabs, a tab can be dragged down; a folder dropped between a
        # folder and its first subfolder joins it, and below the last tab leaves.
        r = b.chrome_async(SB_NEST + """
          const [resolve] = arguments;
          const wait = ms => new Promise(r => setTimeout(r, ms));
          (async () => {
            const out = {};
            const made = [];
            try {
              const t = u => { const x = gBrowser.addTrustedTab(u); made.push(x); return x; };
              const loose1 = t("about:robots");
              const A = gBrowser.addTabGroup([t("about:license")], { label: "D-A" });
              const C = gBrowser.addTabGroup([t("about:logo")], { label: "D-C" });
              const B = gBrowser.addTabGroup([t("about:mozilla")], { label: "D-B" });
              const loose2 = t("about:credits");
              await wait(400);
              SB.setFolderParent(window, C, A);
              await wait(300);
              const order = () => [...gBrowser.tabContainer.arrowScrollbox.children].filter(e => made.includes(e) || e.localName == "tab-group" && e.label.startsWith("D-")).map(e => e.localName == "tab-group" ? e.label : e === loose1 ? "t1" : "t2");
              const drag = async (el, target, dy, dx) => {
                const first = [...gBrowser.tabContainer.arrowScrollbox.children].find(e => made.includes(e) || (e.localName == "tab-group" && e.label.startsWith("D-")));
                (first.localName == "tab-group" ? first.querySelector(".tab-group-label-container") : first).scrollIntoView({ block: "start" });
                await wait(300);
                const r0 = el.getBoundingClientRect();
                const dt = new DataTransfer();
                const ev = (type, node, x, y) => node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y, screenX: x + window.mozInnerScreenX, screenY: y + window.mozInnerScreenY }));
                const x0 = r0.left + dx, y0 = r0.top + r0.height / 2;
                ev("dragstart", el, x0, y0);
                // A dragged folder collapses, which can shift and scroll the
                // list: aim at where the target is now, as a person would.
                await wait(300);
                const rt = target.getBoundingClientRect(), x = rt.left + dx, y = rt.top + dy + (y0 - r0.top);
                for (let i = 1; i <= 10; i++) { ev("dragover", gBrowser.tabContainer, x, y0 + (y - y0) * i / 10); await wait(40); }
                ev("drop", gBrowser.tabContainer, x, y);
                ev("dragend", el, x, y);
                await wait(500);
              };
              await drag(loose1, loose2, loose2.getBoundingClientRect().height - 4, 40);
              out.tabDown = order().at(-1) === "t1";
              await drag(B.querySelector(".tab-group-label"), C.querySelector(".tab-group-label"), 4, 40);
              out.dropIn = SB.folderParent(window, B) === A;
              await drag(C.querySelector(".tab-group-label"), loose1, loose1.getBoundingClientRect().height - 4, 10);
              out.dropOut = SB.folderParent(window, C) === null && order().at(-1) === "D-C";
              out.order = order();
            } catch (e) { out.error = String(e) + e.stack; }
            for (const g of [...gBrowser.tabGroups].filter(g => g.label.startsWith("D-"))) gBrowser.removeTabGroup(g);
            for (const x of made) if (x.isConnected) gBrowser.removeTab(x, { animate: false });
            await wait(300);
            resolve(out);
          })();
        """)
        check("drag (4.5): with New Tab above the tabs a tab drags down; a folder dropped by a folder's subfolders joins it, below the last tab it leaves", r.get("tabDown") and r["dropIn"] and r["dropOut"], str(r))

        # ------------------------------------- private window (bug report 2, 6.3)
        r = b.chrome_async("""
          const [resolve] = arguments;
          const normalW = Math.round(document.getElementById("sidebar-container").getBoundingClientRect().width);
          const pw = OpenBrowserWindow({ private: true });
          const wait = ms => new Promise(r => setTimeout(r, ms));
          (async () => {
            await new Promise(r => pw.addEventListener("load", r, { once: true }));
            await pw.delayedStartupPromise;
            await wait(1200);
            const d = pw.document;
            const rect = s => { const e = d.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return b.width && b.height ? b : null; };
            const sb = rect("#sidebar-container");
            const ov = rect("#nav-bar-overflow-button");
            const btns = [...d.querySelectorAll("#nav-bar-customization-target > .toolbarbutton-1")].map(e => e.getBoundingClientRect()).filter(b => b.width);
            const overlaps = ov ? btns.some(b => b.left < ov.right - 1 && b.right > ov.left + 1) : false;
            const ind = d.getElementById("skein-privacy-indicator");
            const out = {
              vertical: d.documentElement.hasAttribute("skein-sidebar-toolbar"),
              width: sb && Math.round(sb.width), normalW, overlaps,
              indicator: ind?.parentNode?.id, indicatorShown: !!rect("#skein-privacy-indicator"),
              add: !!rect(".skein-space-add"),
              urlbar: !!rect("#urlbar") && rect("#urlbar").right <= sb.right,
            };
            const { SkeinSpaces } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinSpaces.sys.mjs");
            SkeinSpaces._openMoreMenu(pw, d.querySelector(".skein-footer-more"));
            await wait(300);
            const menu = d.getElementById("skein-more-menu");
            out.endItem = !!menu?.querySelector("#skein-more-end-private");
            out.noSpaceItems = !menu?.querySelector("#skein-more-new-space, #skein-more-home");
            menu?.hidePopup();
            const { SkeinFocus } = ChromeUtils.importESModule("moz-src:///browser/components/skein/SkeinFocus.sys.mjs");
            SkeinFocus.showBar(pw);
            await wait(400);
            const actions = [...d.querySelectorAll("#skein-newtab-actions .skein-nta-action, #skein-newtab-actions button")].filter(n => !n.hidden).map(n => n.textContent);
            out.actions = actions;
            pw.close();
            resolve(out);
          })();
        """)
        check("private window (6.3): sidebar layout at the normal width, no toolbar overlap, IP warning in the footer, no space controls", r["vertical"] and abs((r["width"] or 0) - r["normalW"]) <= 2 and not r["overlaps"] and r["indicator"] == "skein-sidebar-footer" and r["indicatorShown"] and not r["add"] and r["urlbar"], str(r))
        check("private window (6.3): End private session in the menu; new-tab actions without Home or New space", r["endItem"] and r["noSpaceItems"] and r["actions"] and not any("New space" in a or a.startswith("Home") for a in r["actions"]), str(r))

        # ---------------------------------- customization: agent experience
        from importlib import import_module  # noqa: F401
        seen_pending = []
        def ask(dry=False, timeout=10):
            rid = os.urandom(4).hex()
            write(".request.json", {"id": rid, "dryRun": dry})
            deadline = time.time() + timeout
            while time.time() < deadline:
                time.sleep(0.05)
                try:
                    d = json.load(open(os.path.join(CUSTOM, ".dry-run.json" if dry else ".status.json")))
                except Exception:
                    continue
                if d.get("request") == rid:
                    if d.get("state") == "pending":
                        seen_pending.append(rid)
                        continue
                    return d
            return None
        skill("calm", ["css"], chrome_css=".tab-label { font-weight: 600; }\n")
        enable("calm")
        d = ask()
        check("agent: an apply request is answered with what changed and what is on screen", d and d["state"] == "ok" and d["changed"] and d["layout"]["topBar"]["mode"] == "reveal" and d["layout"]["sidebar"]["selector"] == "#sidebar-container" and d["preview"] is None, str(d))
        skill("stuck", ["css"], chrome_css="#skein-topbar { position: relative !important; translate: none !important; opacity: 1 !important; }\n")
        enable("calm", "stuck")
        d = ask(dry=True)
        check("agent: a dry run validates without applying", d and d["ok"] and d["wouldEnable"] == ["calm", "stuck"], str(d))
        d = ask()
        bar = b.chrome("const bar = document.getElementById('skein-topbar'); return new Promise(r => setTimeout(() => r(Math.round(bar.getBoundingClientRect().bottom)), 600))")
        check("agent: a skill that leaves the top bar stuck on screen is rolled back and reported", d and d["state"] == "integrity-failed" and d["integrity"][0]["selector"] == "#skein-topbar" and d.get("fallback") and bar <= 6, f"{d} bar bottom {bar}")
        shutil.rmtree(os.path.join(CUSTOM, "skills", "stuck"))

        # Bug report 2, 14.2 item 4: a glass skill that traps the footer at the
        # top of the sidebar, over the address row, is caught and rolled back.
        skill("glassbar", ["css"], chrome_css="#sidebar-container { backdrop-filter: blur(12px); transform: translateZ(0); }\n#skein-sidebar-footer { position: absolute !important; top: 50px !important; inset-inline: 0 !important; }\n")
        enable("calm", "glassbar")
        d = ask()
        foot = [p for p in (d or {}).get("integrity", []) if p["selector"] in ("#skein-sidebar-footer", "#skein-spaces-widget")]
        check("integrity (14.2.4): footer controls moved over the address row are caught and rolled back", d and d["state"] == "integrity-failed" and foot, str(d and d["integrity"]))
        shutil.rmtree(os.path.join(CUSTOM, "skills", "glassbar"))

        # 14.2 item 6: the dry run runs the live selector check.
        skill("ghost", ["css"], chrome_css="#no-such-element-here { color: #ff0000; }\n")
        enable("calm", "ghost")
        d = ask(dry=True)
        check("dry run (14.2.6): warns about a selector that matches nothing, like the live apply", d and d["ok"] and any(w["code"] == "selector-unmatched" for w in d["warnings"]), str(d))
        shutil.rmtree(os.path.join(CUSTOM, "skills", "ghost"))

        # 14.2 items 7 and 8: answered promptly with a "pending" receipt; quick
        # changes in a row are one snapshot; the start of the session is kept.
        before = b.chrome_async(C + "const [resolve] = arguments; C.listSnapshots().then(resolve);")
        t0 = time.time()
        for weight in (500, 600, 700):
            skill("calm", ["css"], chrome_css=f".tab-label {{ font-weight: {weight}; }}\n")
            enable("calm")
            d = ask()
        took = time.time() - t0
        after = b.chrome_async(C + "const [resolve] = arguments; C.listSnapshots().then(resolve);")
        check("apply (14.2.7): every answer comes promptly", d and d["state"] == "ok" and took < 9, f"{took:.1f}s {d and d['state']}")
        # A request that arrives while an apply is running: a pending receipt
        # at once, then the answer from the apply queued after it (its own id).
        ack = b.chrome_async(C + """
          const [resolve] = arguments;
          (async () => {
            await IOUtils.writeUTF8(PathUtils.join(C.dir, ".request.json"), JSON.stringify({ id: "busy1", dryRun: false }));
            C.reload("test-busy");
            await C._takeRequest();
            await C._statusWrite;
            resolve(JSON.parse(await IOUtils.readUTF8(PathUtils.join(C.dir, ".status.json"))));
          })();
        """)
        deadline = time.time() + 10
        final = None
        while time.time() < deadline and not final:
            time.sleep(0.1)
            try:
                x = json.load(open(os.path.join(CUSTOM, ".status.json")))
                final = x if x.get("request") == "busy1" and x.get("state") != "pending" else None
            except Exception:
                pass
        check("apply (14.2.7): a request during a running apply gets 'pending' at once, then its own answer", ack.get("state") == "pending" and ack.get("request") == "busy1" and final and final["state"] == "ok", f"{ack} {final and final['state']}")
        check("snapshots (14.2.8): quick changes are one snapshot; 'before an agent session' is kept; one current", len(after) <= len(before) + 1 and after[0]["grouped"] >= 3 and any(x["sessionStart"] for x in after) and sum(1 for x in after if x["current"]) == 1, str([(x["reason"], x["grouped"], x["sessionStart"], x["current"]) for x in after[:6]]))
        recipes = b.chrome("return ChromeUtils.importESModule('moz-src:///browser/components/skein/SkeinSurface.sys.mjs').RECIPES")
        bad_recipes = []
        for rec in recipes:
            files = {k.replace(".", "_"): (v if isinstance(v, str) else json.dumps(v)) for k, v in rec["files"].items()}
            skill(rec["id"], rec["touches"], **files)
            enable(rec["id"])
            d = ask()
            if not d or d["state"] != "ok":
                bad_recipes.append([rec["id"], d and d["state"], d and (d["errors"] or d["integrity"])])
            shutil.rmtree(os.path.join(CUSTOM, "skills", rec["id"]))
        enable()
        ask()
        b.chrome("for (const p of ['skein.ui.topBar', 'skein.ui.topBarPinned', 'skein.ui.topBarJoin', 'browser.toolbars.bookmarks.visibility']) Services.prefs.clearUserPref(p)")
        check("agent: every SKILL.md recipe applies cleanly on the live window", not bad_recipes, str(bad_recipes))
        md = open(os.path.join(CUSTOM, "SKILL.md")).read()
        check("agent docs (14.2.9): preview-off guidance, pending state, grouped history", all(x in md for x in ["ask the user to turn on", "apply one small change first", "`pending`", "Before an agent session"]), "")
        check("agent: SKILL.md maps the window (top bar, sidebar box per layout, root attributes, read-only colours) and has no made-up trigger", all(x in md for x in ["#skein-topbar", "#sidebar-container", "skein-sidebar-toolbar", "skein-compact", "--skein-active-sidebar-bg", "## Recipes", ".skein/apply.py"]) and "skein-topbar-trigger" not in md and os.path.exists(os.path.join(CUSTOM, ".skein", "apply.py")), "")

    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    shutil.rmtree(TMP, ignore_errors=True)
    sys.exit(1 if failed else 0)


main()
