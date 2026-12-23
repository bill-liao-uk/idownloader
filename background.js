import { DownloadEngine } from "./src/engine.js";
import { STATUS, WATCHDOG_ALARM } from "./src/constants.js";
import { safeHttpUrl } from "./src/format.js";
import { offscreenRequest } from "./src/offscreen-client.js";

const engine = new DownloadEngine();
const DASHBOARD_URL = chrome.runtime.getURL("dashboard.html");
const ready = engine.init();
ready.catch((error) => console.error("File Downloader initialization failed:", error));

let lastActiveTabId = null;
const pageLinksCache = new Map();

/* -------------------------------------------------------------------------- */
/* Engine hooks                                                               */
/* -------------------------------------------------------------------------- */

engine.onChange = (state) => {
  void updateBadge(state);
};

engine.onFinished = (download, success) => {
  void notifyFinished(download, success);
};

async function updateBadge(state) {
  const count = state.downloads.filter((item) =>
    [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING].includes(item.status)
  ).length;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: "#4f46e5" });
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
    await chrome.action.setTitle({
      title: count > 0 ? `File Downloader — ${count} active` : "Open File Downloader"
    });
  } catch {
    // Badge updates are best-effort.
  }
}

let lastNotificationStatus = null;

async function recordNotificationStatus(status) {
  lastNotificationStatus = status;
  try {
    await chrome.storage.local.set({ lastNotificationStatus: status });
  } catch {
    // Diagnostics are best-effort.
  }
}

async function readNotificationStatus() {
  if (lastNotificationStatus) return lastNotificationStatus;
  try {
    const stored = await chrome.storage.local.get("lastNotificationStatus");
    lastNotificationStatus = stored?.lastNotificationStatus || null;
  } catch {
    lastNotificationStatus = null;
  }
  return lastNotificationStatus;
}

function createDesktopNotification(notificationId, options) {
  return new Promise((resolve, reject) => {
    try {
      chrome.notifications.create(notificationId, options, (createdId) => {
        const error = chrome.runtime.lastError?.message;
        if (error) reject(new Error(error));
        else resolve(createdId || notificationId);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function getNotificationPermissionLevel() {
  return new Promise((resolve) => {
    try {
      chrome.notifications.getPermissionLevel((level) => resolve(level || "unknown"));
    } catch {
      resolve("unknown");
    }
  });
}

function desktopNotificationOptions({ title, message, priority = 1, requireInteraction = true }) {
  return {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title,
    message: String(message || "").slice(0, 240),
    contextMessage: "Chrome File Downloader",
    priority,
    requireInteraction,
    silent: true,
    isClickable: true
  };
}

async function playNotificationSound() {
  try {
    const response = await offscreenRequest({ type: "PLAY_NOTIFICATION_SOUND" });
    if (!response?.ok) {
      return { sound: "failed", soundError: response?.error || "Could not play notification sound." };
    }
    return { sound: "played", soundError: null };
  } catch (error) {
    return { sound: "failed", soundError: error?.message || String(error) };
  }
}

async function showDesktopNotification({ kind, title, message, priority = 1, requireInteraction = true }) {
  const permission = await getNotificationPermissionLevel();
  if (permission !== "granted") {
    const error =
      "Desktop notifications are blocked for this extension. Enable notifications for Chrome File Downloader in Chrome and your system settings.";
    await recordNotificationStatus({ ok: false, kind, title, message, error, permission, at: Date.now() });
    throw new Error(error);
  }
  const notificationId = `fd-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const createdId = await createDesktopNotification(
      notificationId,
      desktopNotificationOptions({ title, message, priority, requireInteraction })
    );
    const sound = await playNotificationSound();
    await recordNotificationStatus({
      ok: true,
      kind,
      title,
      message,
      notificationId: createdId,
      permission,
      ...sound,
      at: Date.now()
    });
    return createdId;
  } catch (error) {
    const text = error?.message || String(error);
    await recordNotificationStatus({ ok: false, kind, title, message, error: text, permission, at: Date.now() });
    throw error;
  }
}

function savedDestinationLabel(download) {
  if (download.customDirectory && download.savedPath) {
    const name = download.saveName || download.filename;
    if (name && download.savedPath.endsWith(name)) {
      return download.savedPath.slice(0, -name.length).replace(/\/+$/, "");
    }
    return download.savedPath;
  }
  return download.folder || "";
}

async function notifyFinished(download, success) {
  let title = "Download complete";
  const destination = savedDestinationLabel(download);
  let message = `${download.filename} was saved${destination ? ` to ${destination}` : ""}${
    download.integrity === "verified" ? " and verified with SHA-256" : ""
  }.`;
  if (!success) {
    title = download.failureCode === "CHECKSUM_MISMATCH" ? "Integrity check failed" : "Download failed";
    message = `${download.filename}: ${download.error || "The download failed."}`;
  }
  if (!engine.settings.notifications) {
    await recordNotificationStatus({
      ok: false,
      skipped: true,
      kind: "download",
      title,
      message,
      error: "Desktop notifications are turned off.",
      at: Date.now()
    });
    return;
  }
  try {
    await showDesktopNotification({
      kind: "download",
      title,
      message,
      priority: success ? 1 : 2
    });
  } catch (error) {
    console.error("Could not show download notification:", error);
  }
}

async function notifySimple(title, message) {
  if (!engine.settings.notifications) return;
  try {
    await showDesktopNotification({ kind: "info", title, message, priority: 1, requireInteraction: false });
  } catch (error) {
    console.warn("Could not show notification:", error);
  }
}

async function testDesktopNotification() {
  await ready;
  if (!engine.settings.notifications) {
    const error = "Desktop notifications are turned off. Enable the Desktop notifications checkbox first.";
    await recordNotificationStatus({ ok: false, kind: "test", title: "Test notification", message: "", error, at: Date.now() });
    return { ok: false, permission: await getNotificationPermissionLevel(), error };
  }
  const title = "File Downloader notifications are working";
  const message = "You will be notified here when a download finishes or fails.";
  try {
    const notificationId = await showDesktopNotification({ kind: "test", title, message, priority: 1 });
    return { ok: true, permission: "granted", notificationId };
  } catch (error) {
    return { ok: false, error: error?.message || "Could not create a test notification." };
  }
}

/* -------------------------------------------------------------------------- */
/* Download manager window                                                    */
/* -------------------------------------------------------------------------- */

async function openManagerWindow({ focus = true } = {}) {
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find(
    (tab) =>
      typeof tab.url === "string" &&
      (tab.url === DASHBOARD_URL ||
        tab.url.startsWith(`${DASHBOARD_URL}#`) ||
        tab.url.startsWith(`${DASHBOARD_URL}?`))
  );
  if (existing) {
    if (focus) {
      try {
        await chrome.tabs.update(existing.id, { active: true });
        await chrome.windows.update(existing.windowId, { focused: true });
      } catch {
        // The window may have been closed between querying and focusing.
      }
    }
    return existing.windowId;
  }
  const created = await chrome.windows.create({
    url: DASHBOARD_URL,
    type: "popup",
    width: 1160,
    height: 880,
    focused: focus
  });
  return created?.id ?? null;
}

/* -------------------------------------------------------------------------- */
/* Active page tracking and detected links                                    */
/* -------------------------------------------------------------------------- */

function rememberTab(tabId, url) {
  if (!Number.isInteger(tabId)) return;
  if (url !== undefined && !safeHttpUrl(url)) return;
  lastActiveTabId = tabId;
}

function rememberSenderTab(sender) {
  if (sender?.tab?.id !== undefined && safeHttpUrl(sender.tab.url)) rememberTab(sender.tab.id);
}

async function rememberActiveTabInWindow(windowId) {
  if (!Number.isInteger(windowId) || windowId === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const win = await chrome.windows.get(windowId);
    if (win.type !== "normal") return;
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (tab && safeHttpUrl(tab.url)) rememberTab(tab.id);
  } catch {
    // Ignore windows that disappeared.
  }
}

async function getPageTab() {
  if (Number.isInteger(lastActiveTabId)) {
    try {
      const tab = await chrome.tabs.get(lastActiveTabId);
      if (tab && safeHttpUrl(tab.url)) return tab;
      lastActiveTabId = null;
    } catch {
      lastActiveTabId = null;
    }
  }
  try {
    const activeNormal = (await chrome.tabs.query({ active: true, windowType: "normal" })).filter((tab) =>
      safeHttpUrl(tab.url)
    );
    if (activeNormal.length) {
      activeNormal.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      rememberTab(activeNormal[0].id);
      return activeNormal[0];
    }
  } catch {
    // Fall through to the last focused window.
  }
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab && safeHttpUrl(tab.url)) return tab;
  } catch {
    // No accessible page tab.
  }
  return null;
}

async function getPageLinks() {
  const tab = await getPageTab();
  if (!tab) {
    return { tabId: null, pageUrl: null, pageTitle: "", resources: [] };
  }
  let response = null;
  try {
    response = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_LINKS" });
  } catch {
    response = null;
  }
  if (response?.resources) {
    const entry = {
      pageUrl: response.pageUrl || tab.url || "",
      pageTitle: response.pageTitle || tab.title || "",
      resources: response.resources
    };
    pageLinksCache.set(tab.id, entry);
    return { tabId: tab.id, ...entry };
  }
  const cached = pageLinksCache.get(tab.id);
  return {
    tabId: tab.id,
    pageUrl: cached?.pageUrl || tab.url || "",
    pageTitle: cached?.pageTitle || tab.title || "",
    resources: cached?.resources || []
  };
}

/* -------------------------------------------------------------------------- */
/* Capturing downloads                                                        */
/* -------------------------------------------------------------------------- */

async function captureDownload(input, sender) {
  rememberSenderTab(sender);
  const url = safeHttpUrl(input.url);
  if (!url) throw new Error("Only http:// and https:// links can be downloaded.");
  await ready;
  try {
    await openManagerWindow({ focus: true });
  } catch (error) {
    console.warn("Could not open the download window:", error);
  }
  const record = await engine.enqueue({
    url,
    filename: input.filename || undefined,
    referrer: input.referrer || sender?.tab?.url || undefined,
    source: input.source || "capture"
  });
  return record;
}

async function handleContextMenu(info, tab) {
  if (tab?.id !== undefined) rememberTab(tab.id, tab.url);
  switch (info.menuItemId) {
    case "fd-open-manager":
      await openManagerWindow({ focus: true });
      return;
    case "fd-download-link": {
      if (!safeHttpUrl(info.linkUrl)) {
        await notifySimple("File Downloader", "This link cannot be downloaded.");
        return;
      }
      await captureDownload({ url: info.linkUrl, referrer: tab?.url, source: "context-menu" }, { tab });
      return;
    }
    case "fd-download-media": {
      if (!safeHttpUrl(info.srcUrl)) {
        await notifySimple("File Downloader", "This media URL cannot be downloaded.");
        return;
      }
      await captureDownload({ url: info.srcUrl, referrer: tab?.url, source: "context-menu" }, { tab });
      return;
    }
    case "fd-download-page-files": {
      if (!tab?.id) return;
      await ready;
      const page = await getPageLinks();
      const items = (page.resources || [])
        .filter((resource) => safeHttpUrl(resource.url))
        .map((resource) => ({
          url: resource.url,
          referrer: page.pageUrl || tab.url,
          source: "page"
        }));
      if (!items.length) {
        await notifySimple("File Downloader", "No downloadable files were found on this page.");
        return;
      }
      await openManagerWindow({ focus: false });
      await engine.enqueueMany(items);
      return;
    }
    default:
      break;
  }
}

function createContextMenus() {
  chrome.contextMenus.removeAll(() => {
    const create = (properties) => {
      chrome.contextMenus.create(properties, () => {
        void chrome.runtime.lastError;
      });
    };
    create({ id: "fd-download-link", title: "Download link with File Downloader", contexts: ["link"] });
    create({ id: "fd-download-media", title: "Download media with File Downloader", contexts: ["image", "video", "audio"] });
    create({ id: "fd-separator-1", type: "separator", contexts: ["link", "image", "video", "audio"] });
    create({ id: "fd-download-page-files", title: "Download all files on this page", contexts: ["page"] });
    create({ id: "fd-separator-2", type: "separator", contexts: ["action"] });
    create({ id: "fd-open-manager", title: "Open File Downloader", contexts: ["action"] });
  });
}

/* -------------------------------------------------------------------------- */
/* Opening and revealing completed files                                      */
/* -------------------------------------------------------------------------- */

async function openDownload(id) {
  await ready;
  const record = engine.getRecord(id);
  if (!record) throw new Error("Download not found.");
  if (record.status !== STATUS.COMPLETED) throw new Error("Only completed downloads can be opened.");
  if (record.customDirectory) {
    const response = await offscreenRequest({
      type: "OPEN_CUSTOM_FILE",
      downloadId: record.id,
      filename: record.saveName || record.filename
    });
    if (!response?.ok) throw new Error(response?.error || "Could not open the file.");
    await chrome.tabs.create({ url: response.objectUrl });
    return { ok: true };
  }
  if (record.chromeDownloadId === null) throw new Error("This file is not linked to a saved download.");
  try {
    await chrome.downloads.open(record.chromeDownloadId);
  } catch (error) {
    throw new Error(`Could not open the file. ${error?.message || "It may have been moved or deleted."}`);
  }
  return { ok: true };
}

async function revealDownload(id) {
  await ready;
  const record = engine.getRecord(id);
  if (!record) throw new Error("Download not found.");
  if (record.status !== STATUS.COMPLETED) throw new Error("Only completed downloads can be shown in the folder.");
  if (record.customDirectory) {
    throw new Error("Reveal in folder is not available for custom folders. Use Open to view the file.");
  }
  if (record.chromeDownloadId !== null) {
    try {
      await chrome.downloads.show(record.chromeDownloadId);
      return { ok: true };
    } catch {
      // Fall back to opening the default downloads folder below.
    }
  }
  await chrome.downloads.showDefaultFolder();
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* Message routing                                                            */
/* -------------------------------------------------------------------------- */

async function handleMessage(message, sender) {
  if (message.type !== "GET_PAGE_LINKS") rememberSenderTab(sender);
  switch (message.type) {
    case "GET_STATE": {
      await ready;
      return { ok: true, state: engine.getPublicState() };
    }
    case "ENQUEUE_DOWNLOAD": {
      await ready;
      const items = Array.isArray(message.items) ? message.items : [message.item];
      const downloads = await engine.enqueueMany(items);
      return { ok: true, downloads, state: engine.getPublicState() };
    }
    case "CAPTURE_DOWNLOAD": {
      const download = await captureDownload(
        {
          url: message.url,
          filename: message.explicitName ? message.name : undefined,
          referrer: message.referrer || sender?.tab?.url,
          source: "page-link"
        },
        sender
      );
      return { ok: true, download, state: engine.getPublicState() };
    }
    case "PAGE_LINKS": {
      if (sender?.tab?.id !== undefined) {
        pageLinksCache.set(sender.tab.id, {
          pageUrl: message.pageUrl || sender.tab.url || "",
          pageTitle: message.pageTitle || sender.tab.title || "",
          resources: Array.isArray(message.resources) ? message.resources.slice(0, 150) : []
        });
      }
      return { ok: true };
    }
    case "GET_PAGE_LINKS": {
      await ready;
      return { ok: true, page: await getPageLinks() };
    }
    case "PAUSE_DOWNLOAD": {
      await ready;
      const download = await engine.pauseDownload(message.id);
      return { ok: true, download, state: engine.getPublicState() };
    }
    case "RESUME_DOWNLOAD": {
      await ready;
      const download = await engine.resumeDownload(message.id);
      return { ok: true, download, state: engine.getPublicState() };
    }
    case "CANCEL_DOWNLOAD": {
      await ready;
      const download = await engine.cancelDownload(message.id);
      return { ok: true, download, state: engine.getPublicState() };
    }
    case "RETRY_DOWNLOAD": {
      await ready;
      const download = await engine.retryDownload(message.id);
      return { ok: true, download, state: engine.getPublicState() };
    }
    case "REMOVE_DOWNLOAD": {
      await ready;
      await engine.removeDownload(message.id);
      return { ok: true, state: engine.getPublicState() };
    }
    case "PAUSE_ALL": {
      await ready;
      const result = await engine.pauseAll();
      return { ok: true, ...result, state: engine.getPublicState() };
    }
    case "RESUME_ALL": {
      await ready;
      const result = await engine.resumeAll();
      return { ok: true, ...result, state: engine.getPublicState() };
    }
    case "CLEAR_FINISHED": {
      await ready;
      const result = await engine.clearFinished();
      return { ok: true, ...result, state: engine.getPublicState() };
    }
    case "UPDATE_SETTINGS": {
      await ready;
      const settings = await engine.updateSettings(message.patch || {});
      return { ok: true, settings, state: engine.getPublicState() };
    }
    case "TEST_NOTIFICATION": {
      return testDesktopNotification();
    }
    case "GET_NOTIFICATION_STATUS": {
      return { ok: true, status: await readNotificationStatus() };
    }
    case "OPEN_DOWNLOAD": {
      return openDownload(message.id);
    }
    case "REVEAL_DOWNLOAD": {
      return revealDownload(message.id);
    }
    case "OPEN_MANAGER": {
      await openManagerWindow({ focus: true });
      return { ok: true };
    }
    default:
      return { ok: false, error: `Unknown request: ${message.type}` };
  }
}

/* -------------------------------------------------------------------------- */
/* Event wiring                                                               */
/* -------------------------------------------------------------------------- */

chrome.runtime.onInstalled.addListener(() => {
  createContextMenus();
  ready
    .then(() => engine.handleWatchdog())
    .catch((error) => console.error("Install initialization failed:", error));
});

chrome.runtime.onStartup.addListener(() => {
  ready
    .then(() => engine.handleWatchdog())
    .catch((error) => console.error("Startup resume failed:", error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object" || message.target === "offscreen") return false;
  // Broadcasts sent by the engine are not requests.
  if (message.type === "STATE_UPDATE") return false;
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((error) => {
      console.error(`Request ${message.type} failed:`, error);
      sendResponse({ ok: false, error: error?.message || String(error) });
    });
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab?.id !== undefined) rememberTab(tab.id, tab.url);
  openManagerWindow({ focus: true }).catch((error) => console.error("Could not open download window:", error));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  handleContextMenu(info, tab).catch((error) => {
    console.error("Context-menu action failed:", error);
    void notifySimple("File Downloader", error?.message || "The action failed.");
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== WATCHDOG_ALARM) return;
  ready
    .then(() => engine.handleWatchdog())
    .catch((error) => console.error("Watchdog failed:", error));
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (typeof notificationId !== "string" || !notificationId.startsWith("fd-")) return;
  void chrome.notifications.clear(notificationId);
  void openManagerWindow({ focus: true });
});

chrome.notifications.onButtonClicked.addListener((notificationId) => {
  if (typeof notificationId !== "string" || !notificationId.startsWith("fd-")) return;
  void chrome.notifications.clear(notificationId);
  void openManagerWindow({ focus: true });
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const record = engine.findSavingByObjectUrl(item?.url);
  if (!record) return;
  const filename = record.relativePath || record.saveName || record.filename;
  if (!filename) return;
  suggest({
    filename,
    conflictAction: engine.settings.conflictAction === "overwrite" ? "overwrite" : "uniquify"
  });
});

chrome.downloads.onChanged.addListener((delta) => {
  // Only events for saves initiated by this extension are relevant.
  if (!delta?.state && !delta?.filename) return;
  ready
    .then(() => engine.handleChromeDownloadChanged(delta))
    .catch((error) => console.error("Download state reconciliation failed:", error));
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  void rememberActiveTabInWindow(windowId);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  void rememberActiveTabInWindow(windowId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  pageLinksCache.delete(tabId);
  if (lastActiveTabId === tabId) lastActiveTabId = null;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) pageLinksCache.delete(tabId);
});
