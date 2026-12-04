/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skein default preferences. Every name here was checked against the
// Firefox ESR 153.7.0 source tree (see docs/privacy-defaults.md).

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("app.update.url.manual", "https://github.com/SAKTHIVEL280/skein/releases");
pref("app.update.url.details", "https://github.com/SAKTHIVEL280/skein/releases");
pref("devtools.selfxss.count", 5);

// --- Telemetry, studies, experiments: off -------------------------------
pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.usage.uploadEnabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.archive.enabled", false);
pref("toolkit.telemetry.server", "data:,");
pref("toolkit.telemetry.newProfilePing.enabled", false);
pref("toolkit.telemetry.shutdownPingSender.enabled", false);
pref("toolkit.telemetry.updatePing.enabled", false);
pref("toolkit.telemetry.bhrPing.enabled", false);
pref("toolkit.telemetry.firstShutdownPing.enabled", false);
pref("toolkit.coverage.opt-out", true);
pref("toolkit.coverage.endpoint.base", "");
pref("app.shield.optoutstudies.enabled", false);
pref("app.normandy.enabled", false);
pref("app.normandy.api_url", "");
pref("nimbus.rollouts.enabled", false);
pref("browser.newtabpage.activity-stream.telemetry", false);
pref("browser.search.serpEventTelemetryCategorization.enabled", false);
pref("dom.private-attribution.submission.enabled", false);
pref("browser.tabs.crashReporting.sendReport", false);
pref("browser.crashReports.unsubmittedCheck.autoSubmit2", false);
pref("breakpad.reportURL", "");

// --- Sponsored content, promotions, recommendations: off ----------------
pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.showSponsoredCheckboxes", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.newtabpage.activity-stream.system.showWeather", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.urlbar.suggest.quicksuggest.nonsponsored", false);
pref("browser.urlbar.quicksuggest.dataCollection.enabled", false);
pref("browser.discovery.enabled", false);
pref("extensions.getAddons.showPane", false);
pref("extensions.htmlaboutaddons.recommendations.enabled", false);
pref("browser.vpn_promo.enabled", false);
pref("browser.promo.focus.enabled", false);
pref("browser.preferences.moreFromMozilla", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.shell.checkDefaultBrowser", false);

// --- No built-in AI: Skein ships none ------------------------------------
pref("browser.ml.chat.enabled", false);
pref("browser.ml.enable", false);

// --- Tracking protection and network hygiene ------------------------------
// Standard protection (with Total Cookie Protection) and HTTPS-First: strict
// mode and HTTPS-Only break real sites (speed tests, routers, HTTP-only hosts,
// some players and logins) without a useful privacy gain for most people.
// Both stay one click away in Settings.
pref("browser.contentblocking.category", "standard");
pref("dom.security.https_only_mode", false);
pref("dom.security.https_first", true);
pref("network.prefetch-next", false);
// WebRTC: never expose local addresses; when a page is loaded through a
// proxy (Privacy windows), WebRTC may only use that proxy.
pref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);
pref("media.peerconnection.ice.default_address_only", true);
pref("media.peerconnection.ice.no_host", true);

// --- Skein interface defaults ---------------------------------------------
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("browser.tabs.groups.enabled", true);
pref("skein.customization.enabled", true);
pref("skein.customization.dir", "");
pref("skein.customization.managedPrefs", "{}");
pref("skein.safeMode", false);
pref("skein.spaces.list", "[]");
pref("skein.spaces.showLabels", false);
pref("skein.layout.toolbar.position", "top");
pref("skein.privacy.proxy.host", "");
pref("skein.privacy.proxy.port", 0);
pref("skein.privacy.torBrowserPath", "");
pref("media.eme.enabled", true);
pref("sidebar.verticalTabs.dragToPinPromo.dismissed", true);

// Zen-style layout: vertical tabs in an always-visible sidebar, rounded content.
pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.visibility", "always-show");
pref("sidebar.revamp.round-content-area", true);
pref("sidebar.main.tools", "history,bookmarks");
// The extensions button appears only when an extension needs it.
pref("extensions.unifiedExtensions.button.always_visible", false);
pref("skein.ui.zen", true);

// Focus features (SkeinFocus.sys.mjs).
pref("browser.tabs.closeWindowWithLastTab", false);
// A new window opens on the calm empty page (hidden from the tab list), as in Zen.
pref("browser.startup.homepage", "chrome://browser/content/skein/empty.html");
pref("browser.ctrlTab.sortByRecentlyUsed", true);
pref("browser.toolbars.bookmarks.visibility", "never");
pref("skein.ui.topSearchBar", false);
pref("skein.focus.compact", false);
pref("skein.focus.sidebarHidden", false);
pref("skein.focus.floatingNewTab", true);
pref("skein.ui.topBar", true);
// One toolbar: the address field sits in the sidebar showing the
// site; it floats over the page when focused.
pref("skein.ui.sidebarUrlbar", true);
pref("skein.ui.urlDomainOnly", true);
// Alt alone does not open Firefox's menu bar (never shown in Skein).
pref("ui.key.menuAccessKeyFocuses", false);
pref("skein.ui.tabCloseButton", "hover");
pref("skein.ui.newTabTop", true);
pref("skein.ui.sidebarTools", false);
pref("skein.ui.spaceTint", true);
pref("skein.ui.mediaControls", true);
pref("skein.ui.notes", true);
pref("skein.ui.motion", "smooth");
pref("skein.ui.revealDelay", 200);
pref("skein.ui.homeButton", true);
// First-run tour: shown once, in the first window, then never again.
pref("skein.welcome.done", false);
pref("skein.home.clock", true);
pref("skein.home.tasks", true);
pref("skein.home.note", true);
pref("skein.home.focus", true);
pref("skein.home.scope", "space");
pref("skein.home.grid", false);
// Top bar: joins the sidebar with outward corners; can be kept out for good.
pref("skein.ui.topBarJoin", true);
pref("skein.ui.topBarPinned", false);
// Reveal hidden bars when the pointer reaches or leaves through a window edge.
pref("skein.ui.edgeReveal", true);
// Closing an Essential or a pin unloads it instead (it stays in the sidebar).
pref("skein.tabs.keepPinnedOnClose", true);
// A picture of the window for the agent after each apply (page area blanked). Off until the user opts in.
pref("skein.agent.preview", false);
// One application: private windows group with Skein on the taskbar, and no
// separate "Private Browsing" shortcut is created. Private browsing is a
// toggle in the sidebar's ⋯ menu.
pref("browser.privateWindowSeparation.enabled", false);
// Settings: no "new look" promo banner.
pref("browser.settings-redesign.promo.dismissed", true);
// Settings: no "Firefox Labs" pane.
pref("browser.preferences.experimental.hidden", true);
pref("skein.glance.altClick", true);
// Windows paints a picture of Firefox's default horizontal window (tab strip,
// toolbar) before the real window loads. Skein's window looks nothing like
// it, so start with nothing instead of a stock-Firefox skeleton.
pref("browser.startup.preXulSkeletonUI", false);
pref("skein.agentSkills.install", true);

// Downloads: the toolbar button stays visible (with its progress
// indicator), not only while a download runs.
pref("browser.download.autohideButton", false);

// Containers are part of spaces: Personal, Work, Banking and Shopping exist
// from the start, and "Default" (no container) is always offered.
pref("privacy.userContext.enabled", true);
pref("privacy.userContext.ui.enabled", true);

// No trending or recent searches in the address bar (bug report 2, 6.1).
pref("browser.urlbar.trending.featureGate", false);
pref("browser.urlbar.suggest.trending", false);
pref("browser.urlbar.recentsearches.featureGate", false);
pref("browser.urlbar.suggest.recentsearches", false);
