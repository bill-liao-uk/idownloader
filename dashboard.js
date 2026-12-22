import {
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  STATUS,
  STATUS_LABELS
} from "./src/constants.js";
import * as db from "./src/db.js";
import {
  categoryForFilename,
  dateTokens,
  renderFilename
} from "./src/filename.js";
import {
  clamp,
  extensionOf,
  formatBytes,
  formatDate,
  formatDuration,
  formatSpeed,
  hostFromUrl,
  safeHttpUrl
} from "./src/format.js";
import { normalizeSha256 } from "./src/http.js";

/* -------------------------------------------------------------------------- */
/* Icons, DOM helpers and constants                                           */
/* -------------------------------------------------------------------------- */

const ICONS = {
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  settings: '<path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08A1.7 1.7 0 0 0 10.12 3V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.88Z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  play: '<path d="m7 4 13 8-13 8V4Z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/>',
  retry: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
  open: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  shield: '<path d="M12 3 5 6v5c0 4.5 2.9 8.2 7 10 4.1-1.8 7-5.5 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
  hash: '<path d="M5 9h14M4 15h14M10 3 8 21M16 3l-2 18"/>',
  alert: '<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4M12 17.5v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.01"/>',
  inbox: '<path d="M4 13h4l2 3h4l2-3h4"/><path d="M5 5h14l2 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5l2-8Z"/>',
  sparkles: '<path d="m12 3 1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>'
};

function icon(name) {
  const span = document.createElement("span");
  span.className = "icon-wrap";
  span.innerHTML = `<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return span;
}

function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll("[data-icon]")) {
    const name = node.dataset.icon;
    node.innerHTML = `<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
    if (node.tagName === "SPAN") node.classList.add("icon-wrap");
  }
}

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "hidden") node.hidden = Boolean(value);
    else if (key in node && key !== "list" && key !== "form" && key !== "type") {
      try {
        node[key] = value;
      } catch {
        node.setAttribute(key, value === true ? "" : value);
      }
    } else {
      node.setAttribute(key, value === true ? "" : value);
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
}

const $ = (id) => document.getElementById(id);

const els = {
  main: document.querySelector(".main"),
  navDownloads: $("nav-downloads"),
  navSettings: $("nav-settings"),
  viewDownloads: $("view-downloads"),
  viewSettings: $("view-settings"),
  navActiveCount: $("nav-active-count"),
  statRunning: $("stat-running"),
  statCompleted: $("stat-completed"),
  statFailed: $("stat-failed"),
  statConnections: $("stat-connections"),
  connectionsDot: $("connections-dot"),
  pauseAll: $("pause-all"),
  resumeAll: $("resume-all"),
  openSettings: $("open-settings"),
  addForm: $("add-form"),
  addUrl: $("download-url"),
  addName: $("download-name"),
  addSha: $("download-sha"),
  addSubmit: $("add-submit"),
  addError: $("add-error"),
  detectedCard: $("detected-card"),
  detectedSource: $("detected-source"),
  detectedList: $("detected-list"),
  detectedRefresh: $("detected-refresh"),
  detectedSelectAll: $("detected-select-all"),
  detectedDownload: $("detected-download"),
  detectedCount: $("detected-selected-count"),
  filterChips: $("filter-chips"),
  searchInput: $("search-input"),
  sortSelect: $("sort-select"),
  clearFinished: $("clear-finished"),
  downloadList: $("download-list"),
  emptyState: $("empty-state"),
  emptyTitle: $("empty-title"),
  emptyText: $("empty-text"),
  settingsStatus: $("settings-status"),
  templatePreview: $("template-preview"),
  destBrowser: $("dest-browser"),
  destCustom: $("dest-custom"),
  customDirName: $("custom-dir-name"),
  customDirStatus: $("custom-dir-status"),
  chooseFolder: $("choose-folder"),
  reauthorizeFolder: $("reauthorize-folder"),
  forgetFolder: $("forget-folder"),
  testNotification: $("test-notification"),
  notificationStatus: $("notification-status"),
  toastContainer: $("toast-container")
};

const STATUS_ORDER = {
  downloading: 0,
  merging: 1,
  saving: 2,
  queued: 3,
  paused: 4,
  failed: 5,
  completed: 6,
  cancelled: 7
};

let state = {
  revision: 0,
  settings: { ...DEFAULT_SETTINGS },
  downloads: [],
  activeConnections: 0
};
let downloadsById = new Map();
let filter = "all";
let searchQuery = "";
let sortBy = "newest";
let currentView = "downloads";
let cardRegistry = new Map();
let lastSettingsJson = "";
let settingsStatusTimer = null;
let refreshTimer = null;
let focusRefreshTimer = null;
let pendingActions = new Set();

let customFolder = { handle: null, name: "", permission: "none" };
const detected = { tabId: null, pageUrl: null, pageTitle: "", resources: [] };
const selectedDetected = new Set();

/* -------------------------------------------------------------------------- */
/* Messaging, state and summary                                               */
/* -------------------------------------------------------------------------- */

async function send(message) {
  let response;
  try {
    response = await chrome.runtime.sendMessage(message);
  } catch (error) {
    const text = String(error?.message || error);
    if (/receiving end does not exist|could not establish connection|message port closed/i.test(text)) {
      throw new Error("The extension background worker is not responding. Reload the extension and try again.");
    }
    throw error;
  }
  if (!response) throw new Error("The extension background worker did not respond.");
  if (response.ok === false) throw new Error(response.error || "The request failed.");
  return response;
}

function applyState(nextState, { forceSettings = false } = {}) {
  if (!nextState) return;
  state = {
    revision: nextState.revision || 0,
    settings: { ...DEFAULT_SETTINGS, ...(nextState.settings || {}) },
    downloads: Array.isArray(nextState.downloads) ? nextState.downloads : [],
    activeConnections: nextState.activeConnections || 0
  };
  downloadsById = new Map(state.downloads.map((item) => [item.id, item]));
  updateSummary();
  const settingsJson = JSON.stringify(state.settings);
  if (forceSettings || settingsJson !== lastSettingsJson) {
    lastSettingsJson = settingsJson;
    syncSettingsForm(forceSettings);
    syncDestinationRadios();
    updateTemplatePreview();
  }
  renderList();
}

async function refreshState() {
  try {
    const response = await send({ type: "GET_STATE" });
    applyState(response.state);
  } catch (error) {
    console.warn("State refresh failed:", error);
  }
}

function isActiveForBadge(item) {
  return [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.PAUSED, STATUS.MERGING, STATUS.SAVING].includes(item.status);
}

function updateSummary() {
  const items = state.downloads;
  const active = items.filter(isActiveForBadge).length;
  const running = items.filter((item) => [STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING].includes(item.status)).length;
  const completed = items.filter((item) => item.status === STATUS.COMPLETED).length;
  const failed = items.filter((item) => item.status === STATUS.FAILED).length;
  const connections = state.activeConnections || 0;

  els.navActiveCount.textContent = String(active);
  els.navActiveCount.hidden = active === 0;
  els.statRunning.textContent = String(running);
  els.statCompleted.textContent = String(completed);
  els.statFailed.textContent = String(failed);
  els.statConnections.textContent = `${connections} active connection${connections === 1 ? "" : "s"}`;
  els.connectionsDot.classList.toggle("idle", connections === 0);

  const canPause = items.some((item) => [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.MERGING].includes(item.status));
  const canResume = items.some((item) => item.status === STATUS.PAUSED);
  els.pauseAll.hidden = !canPause;
  els.resumeAll.hidden = !canResume;

  const hasFinished = items.some((item) => [STATUS.COMPLETED, STATUS.FAILED, STATUS.CANCELLED].includes(item.status));
  els.clearFinished.disabled = !hasFinished;
  els.clearFinished.title = hasFinished
    ? "Remove completed, failed and canceled records from history (files are kept)"
    : "No finished records to clear";

  if (currentView === "downloads") {
    const anyBusy = items.some((item) => [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING].includes(item.status));
    if (anyBusy && !refreshTimer) startPolling();
    if (!anyBusy && refreshTimer) stopPolling();
  }
}

function startPolling() {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    if (document.visibilityState === "visible") void refreshState();
  }, 1600);
}

function stopPolling() {
  if (!refreshTimer) return;
  clearInterval(refreshTimer);
  refreshTimer = null;
}

function setView(view, { updateHash = true } = {}) {
  currentView = view === "settings" ? "settings" : "downloads";
  els.viewDownloads.hidden = currentView !== "downloads";
  els.viewSettings.hidden = currentView !== "settings";
  els.navDownloads.classList.toggle("active", currentView === "downloads");
  els.navSettings.classList.toggle("active", currentView === "settings");
  els.main.scrollTop = 0;
  if (currentView === "settings") {
    syncSettingsForm(false);
    syncDestinationRadios();
    void refreshCustomFolder();
    void refreshNotificationStatus();
  } else {
    startPollingIfBusy();
  }
  if (updateHash) {
    try {
      history.replaceState(null, "", currentView === "settings" ? "#settings" : location.pathname + location.search);
    } catch {
      // Ignore history errors in extension pages.
    }
  }
}

function startPollingIfBusy() {
  const anyBusy = state.downloads.some((item) =>
    [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING].includes(item.status)
  );
  if (anyBusy) startPolling();
  else stopPolling();
}

function toast(message, kind = "info") {
  const node = h(
    "div",
    { class: `toast ${kind === "info" ? "" : kind}`, role: "status" },
    icon(kind === "success" ? "check" : kind === "error" ? "alert" : "info"),
    h("span", { text: message })
  );
  els.toastContainer.append(node);
  setTimeout(() => {
    node.classList.add("leaving");
    setTimeout(() => node.remove(), 220);
  }, 4200);
}

async function copyText(text, successMessage = "Copied to clipboard") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast(successMessage, "success");
}

/* -------------------------------------------------------------------------- */
/* Settings form and custom folder                                            */
/* -------------------------------------------------------------------------- */

function settingFields() {
  return [...els.viewSettings.querySelectorAll("[data-setting]")];
}

function syncSettingsForm(force = false) {
  for (const field of settingFields()) {
    const key = field.dataset.setting;
    if (!(key in state.settings)) continue;
    const active = document.activeElement === field;
    if (!force && active && field.type !== "checkbox" && field.tagName !== "SELECT") continue;
    const scale = Number(field.dataset.scale) || 1;
    if (field.type === "checkbox") {
      field.checked = Boolean(state.settings[key]);
    } else if (field.type === "number") {
      field.value = String(Math.round((Number(state.settings[key]) / scale) * 100) / 100);
    } else if (document.activeElement !== field || force) {
      field.value = String(state.settings[key] ?? "");
    }
  }
}

function syncDestinationRadios() {
  const useCustom = Boolean(state.settings.useCustomDirectory);
  els.destCustom.checked = useCustom;
  els.destBrowser.checked = !useCustom;
}

function readSettingField(field) {
  const key = field.dataset.setting;
  if (field.type === "checkbox") return field.checked;
  if (field.type === "number") {
    const scale = Number(field.dataset.scale) || 1;
    let number = Number(field.value);
    if (!Number.isFinite(number)) return state.settings[key];
    const limits = SETTING_LIMITS[key];
    if (limits) {
      number = clamp(number * scale, limits.min, limits.max);
      return Math.round(number);
    }
    return number;
  }
  return field.value;
}

function setFieldFromSettings(field) {
  const key = field.dataset.setting;
  if (!(key in state.settings)) return;
  const scale = Number(field.dataset.scale) || 1;
  if (field.type === "checkbox") field.checked = Boolean(state.settings[key]);
  else if (field.type === "number") field.value = String(Math.round((Number(state.settings[key]) / scale) * 100) / 100);
  else field.value = String(state.settings[key] ?? "");
}

function showSettingsStatus(text, saving = false) {
  if (settingsStatusTimer) clearTimeout(settingsStatusTimer);
  els.settingsStatus.textContent = text;
  els.settingsStatus.classList.toggle("saving", saving);
  els.settingsStatus.classList.remove("hidden");
  if (!saving) {
    settingsStatusTimer = setTimeout(() => els.settingsStatus.classList.add("hidden"), 1500);
  }
}

async function saveSettings(patch, { field = null, silent = false } = {}) {
  if (!silent) showSettingsStatus("Saving…", true);
  try {
    const response = await send({ type: "UPDATE_SETTINGS", patch });
    state.settings = { ...DEFAULT_SETTINGS, ...(response.settings || {}) };
    lastSettingsJson = JSON.stringify(state.settings);
    if (response.state) {
      applyState(response.state);
    } else {
      syncSettingsForm(false);
    }
    if (field) setFieldFromSettings(field);
    if (field?.dataset.setting === "retryBaseDelayMs" || field?.dataset.setting === "retryMaxDelayMs") {
      for (const other of settingFields()) {
        if (["retryBaseDelayMs", "retryMaxDelayMs"].includes(other.dataset.setting) && other !== field && document.activeElement !== other) {
          setFieldFromSettings(other);
        }
      }
    }
    if (!silent) showSettingsStatus("Saved");
    return true;
  } catch (error) {
    if (!silent) {
      showSettingsStatus("Not saved");
      toast(error.message || "Could not save settings.", "error");
    }
    if (field) setFieldFromSettings(field);
    return false;
  }
}

function updateTemplatePreview() {
  if (!els.templatePreview) return;
  const templateField = settingFields().find((field) => field.dataset.setting === "filenameTemplate");
  const template = templateField && templateField.value.trim() ? templateField.value : state.settings.filenameTemplate || "{filename}";
  const tokens = dateTokens(new Date());
  try {
    const preview = renderFilename(template, {
      filename: "quarterly-report.pdf",
      host: "example.com",
      date: new Date()
    });
    els.templatePreview.textContent = preview;
  } catch {
    els.templatePreview.textContent = "quarterly-report.pdf";
  }
  void tokens;
}

async function refreshCustomFolder() {
  let handle = null;
  let storedName = "";
  try {
    const stored = await db.getHandle("customDirectory");
    handle = stored?.handle || null;
    storedName = stored?.name || handle?.name || "";
  } catch {
    handle = null;
  }
  let permission = "none";
  if (handle) {
    try {
      permission = await handle.queryPermission({ mode: "readwrite" });
    } catch {
      permission = "denied";
    }
  }
  customFolder = { handle, name: handle ? storedName || handle.name : "", permission };
  renderCustomFolder();
}

function renderCustomFolder() {
  const { handle, name, permission } = customFolder;
  els.customDirName.textContent = handle ? name : "No folder selected";
  els.customDirStatus.className = "folder-permission";
  if (!handle) {
    els.customDirStatus.textContent = "Not connected";
  } else if (permission === "granted") {
    els.customDirStatus.classList.add("granted");
    els.customDirStatus.textContent = "Write access granted";
  } else if (permission === "prompt") {
    els.customDirStatus.classList.add("prompt");
    els.customDirStatus.textContent = "Permission needed — re-authorize or choose again";
  } else {
    els.customDirStatus.classList.add("denied");
    els.customDirStatus.textContent = "Permission denied";
  }
  els.reauthorizeFolder.hidden = !handle || permission === "granted";
  els.forgetFolder.hidden = !handle;
  els.chooseFolder.textContent = handle ? "Change folder…" : "Choose folder…";
}

function isBlockedFolderPickerError(error) {
  const name = String(error?.name || "");
  const message = String(error?.message || "");
  return name === "SecurityError" || /can.t open this folder|blocked|not allowed|sensitive/i.test(message);
}

async function chooseCustomFolder() {
  if (typeof window.showDirectoryPicker !== "function") {
    toast("This browser does not support choosing a custom folder. Use the Chrome Downloads destination instead.", "error");
    return false;
  }
  try {
    const handle = await window.showDirectoryPicker({
      id: "file-downloader-destination",
      mode: "readwrite",
      startIn: "downloads"
    });
    let permission = await handle.queryPermission({ mode: "readwrite" }).catch(() => "prompt");
    if (permission !== "granted") {
      permission = await handle.requestPermission({ mode: "readwrite" }).catch(() => "denied");
    }
    if (permission !== "granted") {
      toast("Write access to that folder was not granted.", "error");
      await refreshCustomFolder();
      syncDestinationRadios();
      return false;
    }
    await db.setHandle("customDirectory", { handle, name: handle.name });
    customFolder = { handle, name: handle.name, permission };
    renderCustomFolder();
    const saved = await saveSettings(
      { useCustomDirectory: true, customDirectoryName: handle.name },
      { silent: true }
    );
    if (saved) {
      showSettingsStatus("Saved");
      toast(`Custom folder set to “${handle.name}”.`, "success");
    }
    return saved;
  } catch (error) {
    if (error?.name !== "AbortError") {
      console.warn("Folder picker failed:", error);
      if (isBlockedFolderPickerError(error)) {
        toast(
          "Chrome blocks selecting the system Downloads, Documents, Desktop, or home folder itself. Use the Chrome Downloads folder option, or choose a subfolder inside it.",
          "error"
        );
      } else {
        toast(error?.message || "The folder could not be selected.", "error");
      }
    }
    syncDestinationRadios();
    return false;
  }
}

async function reauthorizeCustomFolder() {
  if (!customFolder.handle) return;
  try {
    const permission = await customFolder.handle.requestPermission({ mode: "readwrite" });
    customFolder.permission = permission;
    renderCustomFolder();
    if (permission === "granted") {
      if (state.settings.useCustomDirectory && state.settings.customDirectoryName !== customFolder.name) {
        await saveSettings({ customDirectoryName: customFolder.name }, { silent: true });
      }
      toast("Write access granted.", "success");
    } else {
      toast("Write access was not granted. Custom-folder downloads will fall back to Chrome Downloads.", "error");
    }
  } catch (error) {
    toast(error?.message || "Could not request folder permission.", "error");
  }
}

async function forgetCustomFolder() {
  try {
    await db.deleteHandle("customDirectory");
  } catch {
    // Ignore database cleanup errors.
  }
  customFolder = { handle: null, name: "", permission: "none" };
  renderCustomFolder();
  await saveSettings({ useCustomDirectory: false, customDirectoryName: "" }, { silent: true });
  showSettingsStatus("Saved");
  toast("Custom folder removed. Downloads now use Chrome's Downloads folder.", "info");
}

/* -------------------------------------------------------------------------- */
/* Download list                                                              */
/* -------------------------------------------------------------------------- */

const FILTER_LABELS = {
  all: "downloads",
  active: "active downloads",
  downloading: "actively downloading files",
  queued: "queued downloads",
  paused: "paused downloads",
  completed: "completed downloads",
  failed: "failed downloads",
  cancelled: "canceled downloads"
};

function matchesFilter(item, value) {
  switch (value) {
    case "all":
      return true;
    case "active":
      return [STATUS.QUEUED, STATUS.DOWNLOADING, STATUS.PAUSED, STATUS.MERGING, STATUS.SAVING].includes(item.status);
    case "downloading":
      return [STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING].includes(item.status);
    default:
      return item.status === value;
  }
}

function filteredDownloads() {
  const query = searchQuery.trim().toLowerCase();
  const items = state.downloads.filter((item) => {
    if (!matchesFilter(item, filter)) return false;
    if (!query) return true;
    const haystack = [
      item.filename,
      item.url,
      item.resolvedUrl,
      item.savedPath,
      item.sha256,
      item.expectedSha256,
      item.error,
      STATUS_LABELS[item.status],
      hostFromUrl(item.url)
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return query.split(/\s+/).every((term) => haystack.includes(term));
  });

  const compareName = (a, b) =>
    String(a.filename || "").localeCompare(String(b.filename || ""), undefined, { numeric: true, sensitivity: "base" });
  items.sort((a, b) => {
    switch (sortBy) {
      case "oldest":
        return a.createdAt - b.createdAt;
      case "name-asc":
        return compareName(a, b);
      case "name-desc":
        return compareName(b, a);
      case "size-desc":
        return (b.totalSize ?? -1) - (a.totalSize ?? -1) || b.createdAt - a.createdAt;
      case "size-asc":
        return (a.totalSize ?? Number.MAX_SAFE_INTEGER) - (b.totalSize ?? Number.MAX_SAFE_INTEGER) || b.createdAt - a.createdAt;
      case "status":
        return (STATUS_ORDER[a.status] ?? 99) - (STATUS_ORDER[b.status] ?? 99) || b.createdAt - a.createdAt;
      case "newest":
      default:
        return b.createdAt - a.createdAt;
    }
  });
  return items;
}

function statusLabel(item) {
  if (item.status === STATUS.DOWNLOADING) {
    if (item.phase === "retrying" || item.retryAt) return "Retrying";
    if (item.phase === "probing") return "Connecting";
    return "Downloading";
  }
  if (item.status === STATUS.MERGING) return item.phase === "verifying" ? "Verifying" : "Merging";
  return STATUS_LABELS[item.status] || item.status;
}

function segmentSummary(item) {
  const chunks = item.chunks || [];
  const count = item.totalChunks || chunks.length;
  if (!count) {
    if (item.probed && item.totalSize === 0) return "Empty file";
    return "—";
  }
  if (count === 1) {
    if (!item.probed) return "—";
    return item.supportsRange ? "1 segment" : "1 stream";
  }
  if (chunks.length === count) {
    const complete = chunks.filter((chunk) => chunk.status === "completed").length;
    return `${complete}/${count} done`;
  }
  return `${count} segments`;
}

function integrityLabel(item) {
  if (item.integrity === "verified") return "Verified";
  if (item.integrity === "computed") return "Computed";
  if (item.integrity === "mismatch") return "Mismatch";
  return "—";
}

function buildStats(item) {
  const total = item.totalSize;
  const downloaded = item.downloadedBytes || 0;
  const sizeText = total !== null && total !== undefined ? formatBytes(total) : item.probed ? "Unknown" : "—";
  const downloadedText = formatBytes(downloaded);
  const remainingText = total !== null && total !== undefined ? formatBytes(Math.max(0, total - downloaded)) : "Unknown";
  const segments = segmentSummary(item);
  const connections = `${state.settings.connectionsPerDownload}× per file`;
  const size = { label: "Size", value: sizeText };
  const done = { label: "Downloaded", value: downloadedText };
  const integrity = { label: "Integrity", value: integrityLabel(item) };
  const segmentsStat = { label: "Segments", value: segments };

  switch (item.status) {
    case STATUS.DOWNLOADING: {
      let timeLeft = formatDuration(item.eta);
      if (item.phase === "probing") timeLeft = "Connecting…";
      else if (item.phase === "retrying" || item.retryAt) timeLeft = "Retrying…";
      return [size, done, { label: "Speed", value: formatSpeed(item.speed) }, { label: "Time left", value: timeLeft }, segmentsStat];
    }
    case STATUS.QUEUED:
    case STATUS.PAUSED:
      return [size, done, { label: "Remaining", value: remainingText }, { label: "Connections", value: connections }, segmentsStat];
    case STATUS.MERGING: {
      let stage = "Merging";
      if (item.phase === "verifying") stage = "Verifying SHA-256";
      else if (item.phase === "preparing-save") stage = "Preparing file";
      return [size, done, { label: "Stage", value: stage }, integrity, segmentsStat];
    }
    case STATUS.SAVING:
      return [size, done, { label: "Stage", value: "Saving file" }, integrity, segmentsStat];
    case STATUS.COMPLETED:
      return [size, done, { label: "Completed", value: formatDate(item.completedAt) }, integrity, segmentsStat];
    case STATUS.FAILED:
      return [size, done, { label: "Remaining", value: remainingText }, integrity, segmentsStat];
    case STATUS.CANCELLED:
      return [size, done, { label: "Canceled", value: formatDate(item.completedAt) }, { label: "Remaining", value: remainingText }, segmentsStat];
    default:
      return [size, done, { label: "Status", value: statusLabel(item) }, integrity, segmentsStat];
  }
}

function categoryKey(filename) {
  return categoryForFilename(filename).toLowerCase();
}

function badgeText(filename) {
  const ext = extensionOf(filename);
  if (!ext) return "FILE";
  return ext.length <= 4 ? ext.toUpperCase() : ext.slice(0, 4).toUpperCase();
}

function formatMeta(item) {
  const children = [
    h("span", { class: "file-host", text: hostFromUrl(item.url) || "file" }),
    h("span", { class: "meta-dot" }),
    h("span", { text: formatDate(item.createdAt) })
  ];
  if (item.status === STATUS.COMPLETED && item.savedPath) {
    children.push(
      h("span", { class: "meta-dot" }),
      h(
        "span",
        { class: "saved-path", title: item.customDirectory ? `Custom folder: ${item.savedPath}` : `Saved to ${item.savedPath}` },
        icon(item.customDirectory ? "folder" : "download"),
        h("span", { text: item.savedPath })
      )
    );
  } else if ((item.status === STATUS.MERGING || item.status === STATUS.SAVING) && item.relativePath) {
    children.push(
      h("span", { class: "meta-dot" }),
      h("span", { class: "saved-path", title: `Saving to ${item.relativePath}` }, icon("folder"), h("span", { text: item.relativePath }))
    );
  }
  return children;
}

function createCard(item) {
  const badge = h("div", { class: "file-badge" });
  const nameEl = h("h3", { class: "file-name" });
  const metaEl = h("div", { class: "file-meta" });
  const statusPill = h("span", { class: "status-pill" });
  const titleWrap = h("div", { class: "title-wrap" }, nameEl, metaEl);
  const head = h("div", { class: "card-head" }, titleWrap, statusPill);
  const fill = h("div", { class: "progress-fill" });
  const percentEl = h("span", { class: "progress-percent" });
  const progressRow = h("div", { class: "progress-row" }, h("div", { class: "progress-track" }, fill), percentEl);
  const stats = Array.from({ length: 5 }, () => {
    const label = h("span", { class: "stat-label" });
    const value = h("span", { class: "stat-value" });
    return { label, value, root: h("span", { class: "stat" }, label, value) };
  });
  const statsRow = h("div", { class: "stats-row" }, stats.map((stat) => stat.root));
  const chunkMap = h("div", { class: "chunk-map" });
  chunkMap.hidden = true;
  const errorText = h("span");
  const errorBanner = h("div", { class: "error-banner", hidden: true }, icon("alert"), errorText);
  const noteText = h("span");
  const noteBanner = h("div", { class: "note-banner", hidden: true }, icon("info"), noteText);
  const hashText = h("span", { text: "SHA-256" });
  const hashLabel = h("span", { class: "hash-label" }, icon("shield"), hashText);
  const hashCode = h("code");
  const copyBtn = h(
    "button",
    {
      class: "hash-copy",
      type: "button",
      title: "Copy SHA-256",
      "aria-label": "Copy SHA-256",
      onclick: () => {
        const current = downloadsById.get(item.id);
        if (current?.sha256) void copyText(current.sha256, "SHA-256 copied to clipboard");
      }
    },
    icon("copy")
  );
  const hashRow = h("div", { class: "hash-row", hidden: true }, hashLabel, hashCode, copyBtn);
  const actions = h("div", { class: "card-actions" });
  const main = h(
    "div",
    { class: "card-main" },
    head,
    progressRow,
    statsRow,
    chunkMap,
    errorBanner,
    noteBanner,
    hashRow,
    actions
  );
  const root = h("article", { class: "download-card", dataset: { id: item.id } }, badge, main);
  return {
    root,
    refs: { badge, nameEl, metaEl, metaSig: null, statusPill, fill, percentEl, stats, errorBanner, errorText, noteBanner, noteText, hashRow, hashLabel, hashText, hashCode, actions, actionSig: null, chunkSig: null },
    chunkMap
  };
}

function updateChunkMap(card, item) {
  const chunkMap = card.chunkMap;
  const chunks = item.chunks || [];
  const visible =
    chunks.length > 1 &&
    [STATUS.DOWNLOADING, STATUS.PAUSED, STATUS.QUEUED, STATUS.MERGING, STATUS.FAILED].includes(item.status);
  chunkMap.hidden = !visible;
  if (!visible) {
    card.refs.chunkSig = null;
    return;
  }
  const signature = `${item.status}|${chunks.map((chunk) => chunk.status).join(",")}`;
  if (signature === card.refs.chunkSig) return;
  card.refs.chunkSig = signature;

  const MAX_CELLS = 96;
  const groupSize = Math.max(1, Math.ceil(chunks.length / MAX_CELLS));
  const cells = [];
  for (let start = 0; start < chunks.length; start += groupSize) {
    const group = chunks.slice(start, start + groupSize);
    let statusClass = "pending";
    if (group.some((chunk) => chunk.status === "retrying")) statusClass = "retrying";
    else if (group.some((chunk) => chunk.status === "failed")) statusClass = "failed";
    else if (group.every((chunk) => chunk.status === "completed")) statusClass = "complete";
    else if (group.some((chunk) => chunk.status === "downloading")) statusClass = "downloading";
    const finished = group.filter((chunk) => chunk.status === "completed").length;
    const rangeLabel = group.length > 1 ? `Segments ${start + 1}–${start + group.length}` : `Segment ${start + 1}`;
    cells.push(
      h("span", {
        class: `chunk-cell ${statusClass}`,
        title: `${rangeLabel} of ${chunks.length} · ${finished} complete`
      })
    );
  }
  chunkMap.replaceChildren(...cells);
}

function buildActionButton(label, iconName, variant, action, id, options = {}) {
  const button = h(
    "button",
    {
      class: `action-btn ${variant}`,
      type: "button",
      dataset: { action },
      disabled: Boolean(options.disabled),
      title: options.title || null,
      onclick: () => handleAction(action, id, button)
    },
    icon(iconName),
    h("span", { text: label })
  );
  return button;
}

function buildActions(item) {
  const id = item.id;
  const nodes = [];
  switch (item.status) {
    case STATUS.QUEUED:
      nodes.push(buildActionButton("Pause", "pause", "soft", "pause", id));
      nodes.push(buildActionButton("Cancel", "x", "ghost danger", "cancel", id));
      break;
    case STATUS.DOWNLOADING:
      nodes.push(buildActionButton("Pause", "pause", "soft", "pause", id));
      nodes.push(buildActionButton("Cancel", "x", "ghost danger", "cancel", id));
      break;
    case STATUS.MERGING:
      nodes.push(buildActionButton("Pause", "pause", "soft", "pause", id, { title: "Pause before the file is handed to Chrome" }));
      nodes.push(buildActionButton("Cancel", "x", "ghost danger", "cancel", id));
      break;
    case STATUS.SAVING:
      nodes.push(buildActionButton("Cancel", "x", "ghost danger", "cancel", id, { title: "Cancel saving the file" }));
      break;
    case STATUS.PAUSED:
      nodes.push(buildActionButton("Resume", "play", "primary", "resume", id));
      nodes.push(buildActionButton("Cancel", "x", "ghost danger", "cancel", id));
      nodes.push(buildActionButton("Remove", "trash", "ghost danger", "remove", id));
      break;
    case STATUS.FAILED:
      nodes.push(buildActionButton("Retry", "retry", "primary", "retry", id));
      nodes.push(buildActionButton("Remove", "trash", "ghost danger", "remove", id));
      break;
    case STATUS.CANCELLED:
      nodes.push(buildActionButton("Retry", "retry", "primary", "retry", id));
      nodes.push(buildActionButton("Remove", "trash", "ghost danger", "remove", id));
      break;
    case STATUS.COMPLETED:
      nodes.push(buildActionButton("Open", "open", "primary", "open", id));
      nodes.push(
        buildActionButton("Show in folder", "folder", "ghost", "reveal", id, {
          disabled: Boolean(item.customDirectory),
          title: item.customDirectory
            ? "Reveal in folder is not available for custom folders. Use Open instead."
            : "Reveal the file in Chrome's download folder"
        })
      );
      nodes.push(h("span", { class: "action-spacer" }));
      nodes.push(buildActionButton("Remove", "trash", "ghost danger", "remove", id));
      break;
    default:
      break;
  }
  return nodes;
}

function updateCard(card, item) {
  const { refs } = card;
  card.root.dataset.status = item.status;
  card.root.dataset.id = item.id;

  refs.badge.dataset.category = categoryKey(item.filename);
  refs.badge.textContent = badgeText(item.filename);
  refs.badge.title = `${categoryForFilename(item.filename)} · ${item.mimeType || "file"}`;

  refs.nameEl.textContent = item.filename || "download";
  refs.nameEl.title = item.filename || "download";

  const metaSig = [hostFromUrl(item.url), item.createdAt, item.status, item.savedPath || "", item.relativePath || ""].join("|");
  if (metaSig !== refs.metaSig) {
    refs.metaSig = metaSig;
    refs.metaEl.replaceChildren(...formatMeta(item));
  }

  const label = statusLabel(item);
  refs.statusPill.className = `status-pill status-${item.status}`;
  refs.statusPill.textContent = label;

  const indeterminate = item.totalSize === null || item.totalSize === undefined
    ? item.status === STATUS.DOWNLOADING
    : false;
  const fraction = item.status === STATUS.COMPLETED ? 1 : clamp(Number(item.progress) || 0, 0, 1);
  refs.fill.dataset.status = item.status;
  refs.fill.classList.toggle("indeterminate", indeterminate);
  refs.fill.style.width = indeterminate ? "" : `${(fraction * 100).toFixed(1)}%`;
  refs.percentEl.textContent = indeterminate ? formatBytes(item.downloadedBytes || 0) : `${Math.floor(fraction * 100)}%`;

  const stats = buildStats(item);
  refs.stats.forEach((stat, index) => {
    const data = stats[index] || { label: "", value: "" };
    stat.label.textContent = data.label;
    stat.value.textContent = data.value;
    stat.value.classList.toggle("accent", data.label === "Speed" && item.status === STATUS.DOWNLOADING);
  });

  updateChunkMap(card, item);

  const showError = item.status === STATUS.FAILED && Boolean(item.error);
  refs.errorBanner.hidden = !showError;
  if (showError) refs.errorText.textContent = item.error;

  const showNote = item.status === STATUS.COMPLETED && Boolean(item.note);
  refs.noteBanner.hidden = !showNote;
  if (showNote) refs.noteText.textContent = item.note;

  refs.hashRow.hidden = !item.sha256;
  if (item.sha256) {
    const mismatch = item.integrity === "mismatch";
    const verified = item.integrity === "verified";
    refs.hashLabel.classList.toggle("warn", mismatch);
    refs.hashText.textContent = mismatch ? "SHA-256 mismatch" : verified ? "SHA-256 verified" : "SHA-256";
    refs.hashCode.textContent = item.sha256;
    refs.hashCode.title = item.sha256;
  }

  const actionSig = [item.status, item.customDirectory ? "custom" : "browser", item.probeState || ""].join("|");
  if (actionSig !== refs.actionSig) {
    refs.actionSig = actionSig;
    refs.actions.replaceChildren(...buildActions(item));
  }
}

function renderList() {
  const items = filteredDownloads();
  const visibleIds = new Set(items.map((item) => item.id));
  for (const [id, card] of cardRegistry) {
    if (!visibleIds.has(id)) {
      card.root.remove();
      cardRegistry.delete(id);
    }
  }
  for (const item of items) {
    let card = cardRegistry.get(item.id);
    if (!card) {
      card = createCard(item);
      cardRegistry.set(item.id, card);
    }
    updateCard(card, item);
    els.downloadList.append(card.root);
  }
  const hasItems = items.length > 0;
  els.emptyState.hidden = hasItems;
  if (!hasItems) {
    if (state.downloads.length === 0) {
      els.emptyTitle.textContent = "No downloads yet";
      els.emptyText.textContent =
        "Paste a file URL above, click a download link on any page, or right-click a link and choose “Download link with File Downloader”.";
    } else {
      els.emptyTitle.textContent = "No downloads match this view";
      els.emptyText.textContent = searchQuery.trim()
        ? `Nothing matches “${searchQuery.trim()}” in ${FILTER_LABELS[filter] || "this view"}. Try another search or clear the filter.`
        : `There are no ${FILTER_LABELS[filter] || "matching downloads"} right now. Choose another status filter to see the rest of your history.`;
    }
  }
}

async function handleAction(action, id, button) {
  if (!action || !id) return;
  const key = `${id}:${action}`;
  if (pendingActions.has(key)) return;
  pendingActions.add(key);
  if (button) button.disabled = true;
  try {
    let response = null;
    switch (action) {
      case "pause":
        response = await send({ type: "PAUSE_DOWNLOAD", id });
        break;
      case "resume":
        response = await send({ type: "RESUME_DOWNLOAD", id });
        break;
      case "cancel":
        response = await send({ type: "CANCEL_DOWNLOAD", id });
        break;
      case "retry":
        response = await send({ type: "RETRY_DOWNLOAD", id });
        break;
      case "remove":
        response = await send({ type: "REMOVE_DOWNLOAD", id });
        break;
      case "open": {
        const item = state.downloads.find((entry) => entry.id === id);
        if (
          item &&
          item.status === "completed" &&
          !item.customDirectory &&
          Number.isInteger(item.chromeDownloadId)
        ) {
          try {
            // Call from the click handler so Chrome sees a user gesture.
            await chrome.downloads.open(item.chromeDownloadId);
            response = { ok: true };
            break;
          } catch {
            // Let the background worker report a clearer error.
          }
        }
        response = await send({ type: "OPEN_DOWNLOAD", id });
        break;
      }
      case "reveal":
        response = await send({ type: "REVEAL_DOWNLOAD", id });
        break;
      default:
        throw new Error(`Unknown action: ${action}`);
    }
    if (response?.state) applyState(response.state);
  } catch (error) {
    toast(error?.message || "The action could not be completed.", "error");
    void refreshState();
  } finally {
    pendingActions.delete(key);
    if (button?.isConnected) button.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Detected page files                                                        */
/* -------------------------------------------------------------------------- */

function updateDetectedControls() {
  const count = selectedDetected.size;
  const total = detected.resources.length;
  els.detectedCount.textContent = String(count);
  els.detectedDownload.disabled = count === 0;
  els.detectedSelectAll.textContent = total > 0 && count === total ? "Clear selection" : "Select all";
}

function renderDetected() {
  const { resources, pageTitle, pageUrl } = detected;
  els.detectedCard.hidden = resources.length === 0;
  if (resources.length === 0) {
    els.detectedList.replaceChildren();
    updateDetectedControls();
    return;
  }
  const title = pageTitle || "Untitled page";
  const host = hostFromUrl(pageUrl);
  els.detectedSource.textContent = host ? `${title} · ${host}` : title;
  els.detectedSource.title = pageUrl || "";

  const items = resources.map((resource) => {
    const checkbox = h("input", {
      type: "checkbox",
      checked: selectedDetected.has(resource.url),
      "aria-label": `Select ${resource.name || resource.url}`
    });
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedDetected.add(resource.url);
      else selectedDetected.delete(resource.url);
      updateDetectedControls();
      item.classList.toggle("selected", checkbox.checked);
    });
    const metaChildren = [
      h("span", { text: resource.source === "media" ? "Media" : resource.explicitName ? "Download link" : "Link" })
    ];
    if (resource.ext) metaChildren.push(h("span", { text: `.${resource.ext}` }));
    if (resource.suspicious) metaChildren.push(h("span", { class: "warn-badge", text: "Executable" }));
    const item = h(
      "label",
      { class: "detected-item", title: resource.url },
      checkbox,
      h(
        "span",
        { class: "detected-item-text" },
        h("span", { class: "detected-item-name", text: resource.name || "file" }),
        h("span", { class: "detected-item-meta" }, metaChildren)
      )
    );
    item.classList.toggle("selected", checkbox.checked);
    return item;
  });
  els.detectedList.replaceChildren(...items);
  updateDetectedControls();
}

async function refreshDetected({ manual = false } = {}) {
  try {
    const response = await send({ type: "GET_PAGE_LINKS" });
    const page = response.page || {};
    const resources = Array.isArray(page.resources) ? page.resources : [];
    const previousUrls = new Set(detected.resources.map((resource) => resource.url));
    detected.tabId = page.tabId ?? null;
    detected.pageUrl = page.pageUrl || null;
    detected.pageTitle = page.pageTitle || "";
    detected.resources = resources;
    // Keep selections for links that are still present on the page.
    for (const url of [...selectedDetected]) {
      if (!resources.some((resource) => resource.url === url)) selectedDetected.delete(url);
    }
    if (
      manual &&
      resources.length === 0 &&
      page.pageUrl !== detected.pageUrl
    ) {
      selectedDetected.clear();
    }
    if (manual && resources.length === 0) {
      toast("No downloadable files were found on the active page. Switch to a page tab and try again.", "info");
    }
    void previousUrls;
    renderDetected();
  } catch (error) {
    if (manual) toast(error?.message || "Could not scan the active page.", "error");
  }
}

async function enqueueDetected() {
  const resources = detected.resources.filter((resource) => selectedDetected.has(resource.url));
  if (!resources.length) return;
  els.detectedDownload.disabled = true;
  try {
    const items = resources.map((resource) => ({
      url: resource.url,
      filename: resource.explicitName ? resource.name : undefined,
      mimeType: resource.mimeType || undefined,
      referrer: detected.pageUrl || undefined,
      source: "page"
    }));
    const response = await send({ type: "ENQUEUE_DOWNLOAD", items });
    if (response.state) applyState(response.state);
    selectedDetected.clear();
    renderDetected();
    toast(`Queued ${resources.length} file${resources.length === 1 ? "" : "s"} for download.`, "success");
  } catch (error) {
    toast(error?.message || "Could not queue the selected files.", "error");
    updateDetectedControls();
  }
}

/* -------------------------------------------------------------------------- */
/* Settings controls                                                          */
/* -------------------------------------------------------------------------- */

async function handleDestinationChange(useCustom) {
  if (!useCustom) {
    const saved = await saveSettings({ useCustomDirectory: false });
    if (!saved) syncDestinationRadios();
    return;
  }
  if (!customFolder.handle || !customFolder.name) {
    const ok = await chooseCustomFolder();
    if (!ok) syncDestinationRadios();
    return;
  }
  let permission = customFolder.permission;
  if (permission !== "granted") {
    try {
      permission = await customFolder.handle.requestPermission({ mode: "readwrite" });
    } catch {
      permission = "denied";
    }
    customFolder.permission = permission;
    renderCustomFolder();
  }
  if (permission !== "granted") {
    toast("Permission to write to the custom folder was not granted.", "error");
    syncDestinationRadios();
    return;
  }
  const saved = await saveSettings({
    useCustomDirectory: true,
    customDirectoryName: customFolder.name
  });
  if (!saved) syncDestinationRadios();
}

const textSaveTimers = new Map();

function scheduleTextSettingSave(field) {
  const key = field.dataset.setting;
  if (!key) return;
  if (textSaveTimers.has(key)) clearTimeout(textSaveTimers.get(key));
  textSaveTimers.set(
    key,
    setTimeout(() => {
      textSaveTimers.delete(key);
      if (!field.isConnected) return;
      if (document.activeElement === field) return;
      void saveTextField(field);
    }, 450)
  );
}

async function saveTextField(field, { force = false } = {}) {
  const key = field.dataset.setting;
  if (!key) return;
  if (!force && document.activeElement === field) return;
  const value = readSettingField(field);
  if (value === state.settings[key]) return;
  await saveSettings({ [key]: value }, { field });
}

function wireSettings() {
  for (const field of settingFields()) {
    const key = field.dataset.setting;
    if (field.type === "checkbox" || field.tagName === "SELECT" || field.type === "number") {
      field.addEventListener("change", () => {
        const value = readSettingField(field);
        void saveSettings({ [key]: value }, { field });
      });
      if (field.type === "number") {
        field.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            field.blur();
          }
        });
      }
    } else {
      field.addEventListener("input", () => {
        if (key === "filenameTemplate") updateTemplatePreview();
        scheduleTextSettingSave(field);
      });
      field.addEventListener("blur", () => {
        const timer = textSaveTimers.get(key);
        if (timer) {
          clearTimeout(timer);
          textSaveTimers.delete(key);
        }
        void saveTextField(field, { force: true });
      });
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          field.blur();
        }
      });
    }
  }

  els.destBrowser.addEventListener("change", () => {
    if (els.destBrowser.checked) void handleDestinationChange(false);
  });
  els.destCustom.addEventListener("change", () => {
    if (els.destCustom.checked) void handleDestinationChange(true);
  });
  els.chooseFolder.addEventListener("click", () => {
    void chooseCustomFolder();
  });
  els.reauthorizeFolder.addEventListener("click", () => {
    void reauthorizeCustomFolder();
  });
  els.forgetFolder.addEventListener("click", () => {
    void forgetCustomFolder();
  });
  els.testNotification?.addEventListener("click", () => {
    void sendTestNotification();
  });
}

async function refreshNotificationStatus() {
  const node = els.notificationStatus;
  if (!node) return;
  try {
    const response = await send({ type: "GET_NOTIFICATION_STATUS" });
    const status = response.status;
    if (!status) {
      node.textContent = "No notification sent yet.";
      node.className = "notification-status";
      return;
    }
    const time = new Date(status.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (status.ok) {
      const soundText =
        status.sound === "played"
          ? " (sound played)"
          : status.sound === "failed"
            ? ` (sound failed: ${status.soundError || "unknown error"})`
            : "";
      node.textContent = `Last notification sent at ${time}: ${status.title}${soundText}`;
      node.className = "notification-status success";
    } else if (status.skipped) {
      node.textContent = `Last notification skipped at ${time}: ${status.error || "Notifications are turned off."}`;
      node.className = "notification-status error";
    } else {
      node.textContent = `Last notification failed at ${time}: ${status.error || "Unknown error"}`;
      node.className = "notification-status error";
    }
  } catch {
    // Diagnostics are optional.
  }
}

async function sendTestNotification() {
  const button = els.testNotification;
  if (!button) return;
  button.disabled = true;
  try {
    await send({ type: "TEST_NOTIFICATION" });
    toast(
      "Test notification sent. It stays visible until you dismiss or click it.",
      "success"
    );
  } catch (error) {
    toast(error?.message || "Could not show a test notification.", "error");
  } finally {
    button.disabled = false;
    void refreshNotificationStatus();
  }
}

/* -------------------------------------------------------------------------- */
/* View wiring and initialization                                             */
/* -------------------------------------------------------------------------- */

function wireDownloadsView() {
  els.addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    els.addError.hidden = true;
    let raw = els.addUrl.value.trim();
    if (!raw) return;
    let url = safeHttpUrl(raw);
    if (!url && !/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/\s/.test(raw)) {
      url = safeHttpUrl(`https://${raw}`);
    }
    if (!url) {
      els.addError.textContent = "Enter a valid http:// or https:// URL.";
      els.addError.hidden = false;
      els.addUrl.focus();
      return;
    }
    let expectedSha256;
    const rawSha = els.addSha.value.trim();
    if (rawSha) {
      expectedSha256 = normalizeSha256(rawSha);
      if (!expectedSha256) {
        els.addError.textContent = "Expected SHA-256 must be a 64-character hexadecimal hash.";
        els.addError.hidden = false;
        els.addSha.focus();
        return;
      }
    }
    const filename = els.addName.value.trim() || undefined;
    els.addSubmit.disabled = true;
    try {
      const response = await send({
        type: "ENQUEUE_DOWNLOAD",
        item: {
          url,
          filename,
          expectedSha256,
          referrer: detected.pageUrl || undefined,
          source: "manual"
        }
      });
      if (response.state) applyState(response.state);
      els.addForm.reset();
      document.getElementById("add-options").open = false;
      els.addUrl.focus();
    } catch (error) {
      els.addError.textContent = error?.message || "Could not start the download.";
      els.addError.hidden = false;
    } finally {
      els.addSubmit.disabled = false;
    }
  });

  els.filterChips.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-filter]");
    if (!button) return;
    filter = button.dataset.filter || "all";
    for (const chip of els.filterChips.querySelectorAll(".chip")) {
      chip.classList.toggle("active", chip === button);
    }
    renderList();
  });

  els.searchInput.addEventListener("input", () => {
    searchQuery = els.searchInput.value;
    renderList();
  });

  els.sortSelect.addEventListener("change", () => {
    sortBy = els.sortSelect.value;
    renderList();
  });

  els.clearFinished.addEventListener("click", async () => {
    const before = state.downloads.length;
    els.clearFinished.disabled = true;
    try {
      const response = await send({ type: "CLEAR_FINISHED" });
      if (response.state) applyState(response.state);
      const removed = before - state.downloads.length;
      if (removed > 0) {
        toast(`Removed ${removed} finished record${removed === 1 ? "" : "s"} from history.`, "success");
      } else {
        toast("There are no finished records to clear.", "info");
      }
    } catch (error) {
      toast(error?.message || "Could not clear finished records.", "error");
      void refreshState();
    }
  });

  els.pauseAll.addEventListener("click", async () => {
    els.pauseAll.disabled = true;
    try {
      const response = await send({ type: "PAUSE_ALL" });
      if (response.state) applyState(response.state);
    } catch (error) {
      toast(error?.message || "Could not pause downloads.", "error");
    } finally {
      els.pauseAll.disabled = false;
    }
  });

  els.resumeAll.addEventListener("click", async () => {
    els.resumeAll.disabled = true;
    try {
      const response = await send({ type: "RESUME_ALL" });
      if (response.state) applyState(response.state);
    } catch (error) {
      toast(error?.message || "Could not resume downloads.", "error");
    } finally {
      els.resumeAll.disabled = false;
    }
  });

  els.detectedRefresh.addEventListener("click", () => {
    els.detectedRefresh.disabled = true;
    refreshDetected({ manual: true }).finally(() => {
      els.detectedRefresh.disabled = false;
    });
  });

  els.detectedSelectAll.addEventListener("click", () => {
    const allSelected =
      detected.resources.length > 0 &&
      detected.resources.every((resource) => selectedDetected.has(resource.url));
    if (allSelected) selectedDetected.clear();
    else for (const resource of detected.resources) selectedDetected.add(resource.url);
    renderDetected();
  });

  els.detectedDownload.addEventListener("click", () => {
    void enqueueDetected();
  });
}

function wireNavigation() {
  els.navDownloads.addEventListener("click", () => setView("downloads"));
  els.navSettings.addEventListener("click", () => setView("settings"));
  els.openSettings.addEventListener("click", () => setView("settings"));
  window.addEventListener("hashchange", () => {
    const view = location.hash === "#settings" ? "settings" : "downloads";
    if (view !== currentView) setView(view, { updateHash: false });
  });
}

function wireRuntimeEvents() {
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "STATE_UPDATE" && message.state) {
      applyState(message.state);
      if (currentView === "settings") void refreshNotificationStatus();
    }
    return false;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void refreshState();
      if (currentView === "downloads") {
        void refreshDetected();
      } else {
        void refreshCustomFolder();
        void refreshNotificationStatus();
      }
    }
  });

  window.addEventListener("focus", () => {
    if (focusRefreshTimer) return;
    focusRefreshTimer = setTimeout(() => {
      focusRefreshTimer = null;
      void refreshState();
      if (currentView === "downloads") void refreshDetected();
      else void refreshNotificationStatus();
    }, 400);
  });

  window.addEventListener("beforeunload", () => {
    stopPolling();
    if (refreshTimer) clearInterval(refreshTimer);
    for (const timer of textSaveTimers.values()) clearTimeout(timer);
    textSaveTimers.clear();
  });
}

async function init() {
  hydrateIcons();
  wireNavigation();
  wireDownloadsView();
  wireSettings();
  wireRuntimeEvents();
  setView(location.hash === "#settings" ? "settings" : "downloads", { updateHash: false });
  await refreshState();
  await refreshCustomFolder();
  if (currentView === "downloads") {
    await refreshDetected();
  } else {
    startPollingIfBusy();
  }
  setTimeout(() => {
    if (currentView === "downloads" && document.visibilityState === "visible") {
      void refreshDetected();
    }
  }, 1200);
}

void init();


