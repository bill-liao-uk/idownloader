import {
  CONFLICT_ACTIONS,
  MAX_HISTORY_RECORDS,
  RUNNING_STATUSES,
  STATUS,
  STREAM_FLUSH_BYTES,
  STREAM_FLUSH_INTERVAL_MS,
  WATCHDOG_ALARM
} from "./constants.js";
import { chunkLength, isChunkComplete, planChunks } from "./chunk-plan.js";
import * as db from "./db.js";
import { baseName, makeId, normalizeDownloadUrl, safeHttpUrl } from "./format.js";
import {
  buildSavePath,
  filenameFromUrl,
  inferMimeFromFilename,
  numberedFilename,
  resolveFilename,
  sanitizeFilename
} from "./filename.js";
import {
  computeBackoffDelay,
  errorMessageForStatus,
  expectedSha256FromHeaders,
  isRetryableHttpStatus,
  normalizeSha256,
  parseContentLength,
  parseContentRange
} from "./http.js";
import { offscreenRequest, revokeObjectUrl } from "./offscreen-client.js";
import { migrateStoredSettings, normalizeSettings, SETTINGS_SCHEMA_VERSION } from "./settings.js";
import { Sha256 } from "./sha256.js";

const HASH_SLICE_BYTES = 4 * 1024 * 1024;
const MB = 1024 * 1024;
const MAX_PENDING_FLUSHES = 2;

/* -------------------------------------------------------------------------- */
/* Errors and small helpers                                                   */
/* -------------------------------------------------------------------------- */

class AbortDownloadError extends Error {
  constructor() {
    super("The operation was aborted.");
    this.name = "AbortError";
  }
}

class DownloadError extends Error {
  constructor(message, { code = "DOWNLOAD_ERROR", retryable = false, remoteChanged = false } = {}) {
    super(message);
    this.name = "DownloadError";
    this.code = code;
    this.retryable = retryable;
    this.remoteChanged = remoteChanged;
  }
}

class RetryableError extends DownloadError {
  constructor(message, code = "TRANSIENT_ERROR") {
    super(message, { code, retryable: true });
    this.name = "RetryableError";
  }
}

class NonRetryableError extends DownloadError {
  constructor(message, code = "FATAL_ERROR", options = {}) {
    super(message, { code, retryable: false, ...options });
    this.name = "NonRetryableError";
  }
}

class RangeUnsupportedError extends Error {
  constructor() {
    super("The server does not honor HTTP Range requests.");
    this.name = "RangeUnsupportedError";
  }
}

function abortError() {
  return new AbortDownloadError();
}

function isAbortError(error) {
  return error instanceof AbortDownloadError || error?.name === "AbortError";
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Inactivity watchdog that only reschedules when it actually fires. Streaming
 * bodies can produce thousands of small reads per second; touch() is just a
 * timestamp update instead of clearTimeout/setTimeout on every read.
 */
function createIdleTimeout(timeoutMs, onTimeout) {
  let timer = null;
  let lastActivity = 0;
  let active = false;
  let message = "";

  const check = () => {
    timer = null;
    if (!active) return;
    const remaining = timeoutMs - (Date.now() - lastActivity);
    if (remaining <= 0) {
      active = false;
      onTimeout(message);
      return;
    }
    timer = setTimeout(check, remaining);
  };

  return {
    start(nextMessage) {
      message = nextMessage;
      lastActivity = Date.now();
      active = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, timeoutMs);
    },
    touch() {
      lastActivity = Date.now();
    },
    stop() {
      active = false;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

function discardBody(response) {
  try {
    const result = response?.body?.cancel();
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch {
    // Ignore cancellation errors.
  }
}

function releasePrefetch(prefetch) {
  if (!prefetch) return;
  try {
    prefetch.signal?.removeEventListener("abort", prefetch.onAbort);
  } catch {
    // Ignore listener cleanup errors.
  }
  discardBody(prefetch.response);
}

function headersToObject(headers) {
  const out = {};
  try {
    headers.forEach((value, key) => {
      out[String(key).toLowerCase()] = value;
    });
  } catch {
    // Ignore malformed header collections.
  }
  return out;
}

function shortHash(hash) {
  return `${String(hash).slice(0, 12)}…`;
}

function friendlyNetworkError(error) {
  const message = String(error?.message || "").toLowerCase();
  if (message.includes("failed to fetch") || message.includes("networkerror")) {
    return "Network error. Check your connection and try again.";
  }
  if (message.includes("invalid url") || message.includes("scheme")) {
    return "The server returned an invalid URL.";
  }
  return error?.message ? `Network error: ${error.message}` : "Network error.";
}

function friendlyChromeDownloadError(code) {
  const messages = {
    USER_CANCELED: "Saving was canceled.",
    FILE_FAILED: "The file could not be written to disk.",
    FILE_ACCESS_DENIED: "Access to the download folder was denied.",
    FILE_NO_SPACE: "There is not enough disk space.",
    FILE_NAME_TOO_LONG: "The file name is too long.",
    FILE_TOO_LARGE: "The file is too large for the file system.",
    FILE_VIRUS_INFECTED: "Chrome blocked the file because it may be dangerous.",
    FILE_TRANSIENT_ERROR: "A temporary file error occurred while saving.",
    FILE_BLOCKED: "The file was blocked by policy.",
    FILE_SECURITY_CHECK_FAILED: "The file failed Chrome's security check.",
    FILE_TOO_SHORT: "The saved file was shorter than expected.",
    NETWORK_FAILED: "A network error occurred while saving the file.",
    NETWORK_TIMEOUT: "The network timed out while saving the file.",
    SERVER_FAILED: "The server failed while saving the file.",
    SERVER_BAD_CONTENT: "The server sent invalid content while saving.",
    CRASH: "The browser download crashed."
  };
  return messages[code] || `Chrome reported: ${code || "unknown error"}.`;
}

function defaultChunkState(index, start = 0, end = null) {
  return { index, start, end, received: 0, persisted: 0, status: "pending", error: null };
}

/* -------------------------------------------------------------------------- */
/* Engine                                                                     */
/* -------------------------------------------------------------------------- */

export class DownloadEngine {
  constructor() {
    this.downloads = new Map();
    this.settings = normalizeSettings();
    this.activeTasks = new Map();
    this.ready = null;
    this.persistChain = Promise.resolve();
    this.saveNamingChain = Promise.resolve();
    this.persistTimer = null;
    this.emitTimer = null;
    this.scheduling = false;
    this.scheduleAgain = false;
    this.revision = 0;
    this.onChange = null;
    this.onFinished = null;
  }

  init() {
    if (!this.ready) this.ready = this.#initialize();
    return this.ready;
  }

  async #initialize() {
    const stored = await chrome.storage.local.get(["settings", "downloads", "settingsSchemaVersion"]);
    this.settings = normalizeSettings(
      migrateStoredSettings(stored.settings, stored.settingsSchemaVersion)
    );
    const rawList = Array.isArray(stored.downloads) ? stored.downloads : [];
    this.downloads = new Map();
    for (const raw of rawList) {
      const record = this.#reviveRecord(raw);
      if (record) this.downloads.set(record.id, record);
    }

    await chrome.storage.local.set({
      settings: this.settings,
      settingsSchemaVersion: SETTINGS_SCHEMA_VERSION
    });
    await this.#reconcileAll();
    await this.persistNow();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
  }

  #reviveRecord(raw) {
    if (!raw || typeof raw !== "object" || !raw.id || !safeHttpUrl(raw.url)) return null;
    const now = Date.now();
    const record = {
      id: String(raw.id),
      url: raw.url,
      referrer: raw.referrer || null,
      resolvedUrl: raw.resolvedUrl || null,
      preferredName: raw.preferredName || null,
      filename: sanitizeFilename(raw.filename || filenameFromUrl(raw.url) || "download"),
      mimeType: raw.mimeType || inferMimeFromFilename(raw.filename || ""),
      totalSize: Number.isFinite(raw.totalSize) && raw.totalSize >= 0 ? raw.totalSize : null,
      downloadedBytes: Number.isFinite(raw.downloadedBytes) && raw.downloadedBytes >= 0 ? raw.downloadedBytes : 0,
      supportsRange: typeof raw.supportsRange === "boolean" ? raw.supportsRange : null,
      probed: Boolean(raw.probed),
      validator: raw.validator || null,
      chunks: Array.isArray(raw.chunks)
        ? raw.chunks.map((chunk, index) => ({
            index: Number.isInteger(chunk.index) ? chunk.index : index,
            start: Number(chunk.start) || 0,
            end: chunk.end === null || chunk.end === undefined ? null : Number(chunk.end),
            received: Number(chunk.received) || 0,
            persisted: Number(chunk.persisted) || 0,
            status: "pending",
            error: null
          }))
        : [],
      totalChunks: Number(raw.totalChunks) || (Array.isArray(raw.chunks) ? raw.chunks.length : 0),
      status: Object.values(STATUS).includes(raw.status) ? raw.status : STATUS.QUEUED,
      phase: raw.phase || null,
      speed: 0,
      eta: null,
      error: raw.error || null,
      failureCode: raw.failureCode || null,
      retryCount: 0,
      retriesTotal: Number(raw.retriesTotal) || 0,
      retryAt: null,
      createdAt: Number(raw.createdAt) || now,
      updatedAt: Number(raw.updatedAt) || now,
      startedAt: raw.startedAt || null,
      completedAt: raw.completedAt || null,
      sha256: normalizeSha256(raw.sha256),
      expectedSha256: normalizeSha256(raw.expectedSha256),
      serverSha256: normalizeSha256(raw.serverSha256),
      integrity: raw.integrity || null,
      chromeDownloadId: Number.isInteger(raw.chromeDownloadId) ? raw.chromeDownloadId : null,
      objectUrl: raw.objectUrl || null,
      savedPath: raw.savedPath || null,
      customDirectory: Boolean(raw.customDirectory),
      folder: raw.folder || null,
      relativePath: raw.relativePath || null,
      saveName: raw.saveName || null,
      note: raw.note || null,
      source: raw.source || "manual",
      progress: Number(raw.progress) || 0
    };
    record.expectedSha256 = record.expectedSha256 || null;
    return record;
  }

  async #reconcileAll() {
    for (const record of this.downloads.values()) {
      if (record.status === STATUS.SAVING) {
        if (record.chromeDownloadId === null) {
          // Crashed between "saving" and handing the URL to Chrome. Re-run finalize.
          record.status = STATUS.QUEUED;
          record.phase = "queued";
        }
        continue;
      }
      if (record.status === STATUS.DOWNLOADING || record.status === STATUS.MERGING) {
        record.status = STATUS.QUEUED;
        record.phase = "queued";
      }
      if (record.status === STATUS.QUEUED && !this.settings.autoResumeOnStartup) {
        record.status = STATUS.PAUSED;
        record.phase = "paused";
      }
      if (record.status === STATUS.COMPLETED || record.status === STATUS.CANCELLED) {
        record.chunks = [];
        record.speed = 0;
        record.eta = null;
        continue;
      }
      await this.#reconcileChunks(record);
    }
    await this.reconcileSavingDownloads();
  }

  async #reconcileChunks(record) {
    if (!record.chunks.length) {
      record.downloadedBytes = 0;
      record.speed = 0;
      record.eta = null;
      return;
    }
    let stored = [];
    try {
      stored = await db.getChunks(record.id);
    } catch (error) {
      console.warn("Could not read stored segments:", error);
    }
    const byIndex = new Map(stored.map((entry) => [entry.index, entry]));
    let downloaded = 0;
    for (const chunk of record.chunks) {
      const entry = byIndex.get(chunk.index);
      const actual = entry?.blob?.size || 0;
      const length = chunkLength(chunk, record.totalSize);
      chunk.error = null;
      if (chunk.status === "completed" || entry) {
        if (!entry) {
          chunk.received = 0;
          chunk.persisted = 0;
          chunk.status = "pending";
        } else {
          chunk.received = length === null ? actual : Math.min(actual, length);
          chunk.persisted = chunk.received;
          chunk.status = length !== null && chunk.received >= length ? "completed" : "pending";
        }
      } else {
        chunk.received = 0;
        chunk.persisted = 0;
        chunk.status = "pending";
      }
      downloaded += chunk.received;
    }
    record.downloadedBytes = downloaded;
    record.totalChunks = record.chunks.length;
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.progress = this.#progressFraction(record);
  }

  #progressFraction(record) {
    if (record.status === STATUS.COMPLETED) return 1;
    if (record.totalSize === 0 && record.probed) return 1;
    if (record.totalSize && record.totalSize > 0) {
      return Math.max(0, Math.min(1, record.downloadedBytes / record.totalSize));
    }
    return 0;
  }

  /* ------------------------------------------------------------------------ */
  /* State, persistence and broadcasting                                      */
  /* ------------------------------------------------------------------------ */

  publicDownload(record) {
    const chunks =
      record.status === STATUS.DOWNLOADING ||
      record.status === STATUS.PAUSED ||
      record.status === STATUS.QUEUED ||
      record.status === STATUS.MERGING ||
      record.status === STATUS.FAILED
        ? record.chunks.map((chunk) => ({
            index: chunk.index,
            start: chunk.start,
            end: chunk.end,
            received: chunk.received,
            status: chunk.status,
            error: chunk.error || null
          }))
        : [];
    return {
      id: record.id,
      url: record.url,
      resolvedUrl: record.resolvedUrl,
      filename: record.filename,
      mimeType: record.mimeType,
      totalSize: record.totalSize,
      downloadedBytes: record.downloadedBytes,
      supportsRange: record.supportsRange,
      probed: record.probed,
      chunks,
      totalChunks: record.totalChunks || record.chunks.length,
      status: record.status,
      phase: record.phase,
      speed: record.speed,
      eta: record.eta,
      progress: this.#progressFraction(record),
      error: record.error,
      failureCode: record.failureCode,
      retryCount: record.retryCount,
      retriesTotal: record.retriesTotal,
      retryAt: record.retryAt,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      sha256: record.sha256,
      expectedSha256: record.expectedSha256,
      serverSha256: record.serverSha256,
      integrity: record.integrity,
      chromeDownloadId: record.chromeDownloadId,
      customDirectory: record.customDirectory,
      savedPath: record.savedPath,
      saveName: record.saveName,
      folder: record.folder,
      relativePath: record.relativePath,
      note: record.note,
      source: record.source
    };
  }

  #emitFinished(record, success) {
    try {
      this.onFinished?.(this.publicDownload(record), success);
    } catch (error) {
      console.error("Finished-download hook failed:", error);
    }
  }

  getPublicState() {
    return {
      revision: this.revision,
      settings: { ...this.settings },
      downloads: [...this.downloads.values()].map((record) => this.publicDownload(record)),
      activeConnections: [...this.activeTasks.values()].reduce((sum, task) => sum + (task.activeWorkers || 0), 0)
    };
  }

  #serializeDownload(record) {
    const stripChunks = record.status === STATUS.COMPLETED || record.status === STATUS.CANCELLED;
    const copy = {
      id: record.id,
      url: record.url,
      referrer: record.referrer,
      resolvedUrl: record.resolvedUrl,
      preferredName: record.preferredName,
      filename: record.filename,
      mimeType: record.mimeType,
      totalSize: record.totalSize,
      downloadedBytes: record.downloadedBytes,
      supportsRange: record.supportsRange,
      probed: record.probed,
      validator: record.validator,
      totalChunks: record.totalChunks,
      status: record.status,
      phase: record.phase,
      error: record.error,
      failureCode: record.failureCode,
      retriesTotal: record.retriesTotal,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      sha256: record.sha256,
      expectedSha256: record.expectedSha256,
      serverSha256: record.serverSha256,
      integrity: record.integrity,
      chromeDownloadId: record.chromeDownloadId,
      objectUrl: record.objectUrl,
      savedPath: record.savedPath,
      customDirectory: record.customDirectory,
      folder: record.folder,
      relativePath: record.relativePath,
      saveName: record.saveName,
      note: record.note,
      source: record.source,
      progress: record.progress,
      chunks: stripChunks
        ? []
        : record.chunks.map((chunk) => ({
            index: chunk.index,
            start: chunk.start,
            end: chunk.end,
            received: chunk.received,
            persisted: chunk.persisted,
            status: chunk.status,
            error: chunk.error || null
          }))
    };
    return copy;
  }

  async persistNow() {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const snapshot = [...this.downloads.values()].map((record) => this.#serializeDownload(record));
    this.persistChain = this.persistChain
      .catch(() => {})
      .then(() => chrome.storage.local.set({ downloads: snapshot, settings: { ...this.settings } }));
    return this.persistChain;
  }

  async persistNowQuiet() {
    try {
      await this.persistNow();
    } catch (error) {
      console.error("Could not persist downloads:", error);
    }
  }

  schedulePersist(delay = 1500) {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow().catch((error) => console.error("Could not persist downloads:", error));
    }, delay);
  }

  broadcastState() {
    this.revision += 1;
    const state = this.getPublicState();
    try {
      this.onChange?.(state);
    } catch (error) {
      console.warn("State change hook failed:", error);
    }
    chrome.runtime.sendMessage({ type: "STATE_UPDATE", state }).catch(() => {});
  }

  emitState(immediate = false) {
    if (immediate) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.broadcastState();
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.broadcastState();
    }, 250);
  }

  /* ------------------------------------------------------------------------ */
  /* Settings                                                                 */
  /* ------------------------------------------------------------------------ */

  async updateSettings(patch = {}) {
    this.settings = normalizeSettings({ ...this.settings, ...(patch || {}) });
    await chrome.storage.local.set({ settings: this.settings });
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    return { ...this.settings };
  }

  async updateWatchdog() {
    try {
      const pending = [...this.downloads.values()].some(
        (record) => RUNNING_STATUSES.has(record.status) || record.status === STATUS.QUEUED
      );
      if (pending) {
        const existing = await chrome.alarms.get(WATCHDOG_ALARM);
        if (!existing) await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
      } else {
        await chrome.alarms.clear(WATCHDOG_ALARM);
      }
    } catch (error) {
      console.warn("Could not update watchdog alarm:", error);
    }
  }

  async handleWatchdog() {
    await this.init();
    await this.reconcileSavingDownloads();
    for (const record of this.downloads.values()) {
      if ((record.status === STATUS.DOWNLOADING || record.status === STATUS.MERGING) && !this.activeTasks.has(record.id)) {
        record.status = STATUS.QUEUED;
        record.phase = "queued";
        record.speed = 0;
        record.eta = null;
      }
    }
    this.schedule();
    this.updateWatchdog();
  }

  /* ------------------------------------------------------------------------ */
  /* Queue and lifecycle                                                      */
  /* ------------------------------------------------------------------------ */

  async enqueue(input) {
    const [record] = await this.enqueueMany([input]);
    return record;
  }

  async enqueueMany(inputs) {
    await this.init();
    if (!Array.isArray(inputs) || !inputs.length) throw new Error("No download URLs were provided.");

    const prepared = [];
    for (const input of inputs) {
      const url = safeHttpUrl(input?.url);
      if (!url) throw new Error("Enter a valid http:// or https:// URL.");
      let expected = null;
      if (input.expectedSha256 !== undefined && input.expectedSha256 !== null && String(input.expectedSha256).trim()) {
        expected = normalizeSha256(String(input.expectedSha256));
        if (!expected) throw new Error("Expected SHA-256 must be a 64-character hexadecimal hash.");
      }
      const preferredName = input.filename ? sanitizeFilename(input.filename) : null;
      const initialName = preferredName || sanitizeFilename(filenameFromUrl(url) || "download");
      const now = Date.now();
      prepared.push({
        id: makeId("dl"),
        url,
        referrer: safeHttpUrl(input.referrer) || null,
        resolvedUrl: null,
        preferredName,
        filename: initialName,
        mimeType: input.mimeType || inferMimeFromFilename(initialName),
        totalSize: null,
        downloadedBytes: 0,
        supportsRange: null,
        probed: false,
        validator: null,
        chunks: [],
        totalChunks: 0,
        status: STATUS.QUEUED,
        phase: "queued",
        speed: 0,
        eta: null,
        error: null,
        failureCode: null,
        retryCount: 0,
        retriesTotal: 0,
        retryAt: null,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        completedAt: null,
        sha256: null,
        expectedSha256: expected,
        serverSha256: null,
        integrity: null,
        chromeDownloadId: null,
        objectUrl: null,
        savedPath: null,
        customDirectory: false,
        folder: null,
        relativePath: null,
        saveName: null,
        note: null,
        source: input.source || "manual",
        progress: 0
      });
    }

    for (const record of prepared) this.downloads.set(record.id, record);
    await this.#pruneHistory();
    await this.persistNow();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    return prepared.map((record) => this.publicDownload(record));
  }

  async #pruneHistory() {
    if (this.downloads.size <= MAX_HISTORY_RECORDS) return;
    const removable = [...this.downloads.values()]
      .filter((record) => record.status === STATUS.COMPLETED || record.status === STATUS.CANCELLED || record.status === STATUS.FAILED)
      .sort((a, b) => (a.completedAt || a.createdAt) - (b.completedAt || b.createdAt));
    while (this.downloads.size > MAX_HISTORY_RECORDS && removable.length) {
      const record = removable.shift();
      this.downloads.delete(record.id);
      await db.deleteChunksForDownload(record.id).catch(() => {});
      await db.deleteHandle(`custom:${record.id}`).catch(() => {});
      if (record.objectUrl) revokeObjectUrl(record.objectUrl);
    }
  }

  schedule() {
    if (this.scheduling) {
      this.scheduleAgain = true;
      return;
    }
    this.scheduling = true;
    try {
      do {
        this.scheduleAgain = false;
        const list = [...this.downloads.values()];
        const occupied = list.filter(
          (record) => RUNNING_STATUSES.has(record.status) || this.activeTasks.has(record.id)
        ).length;
        let free = this.settings.maxConcurrentDownloads - occupied;
        if (free <= 0) break;
        const queued = list
          .filter((record) => record.status === STATUS.QUEUED && !this.activeTasks.has(record.id))
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
        for (const record of queued) {
          if (free <= 0) break;
          this.#startDownload(record);
          free -= 1;
        }
      } while (this.scheduleAgain);
    } finally {
      this.scheduling = false;
    }
  }

  #startDownload(record) {
    const token = {
      controller: new AbortController(),
      paused: false,
      canceled: false,
      saving: false,
      samples: [],
      lastSampleBytes: -1,
      progressTimer: null,
      done: null,
      activeWorkers: 0,
      prefetch: null
    };
    record.status = STATUS.DOWNLOADING;
    record.phase = record.probed ? "downloading" : "probing";
    record.error = null;
    record.failureCode = null;
    record.retryCount = 0;
    record.retryAt = null;
    record.speed = 0;
    record.eta = null;
    record.updatedAt = Date.now();
    record.progress = this.#progressFraction(record);
    this.activeTasks.set(record.id, token);
    this.emitState(true);

    token.done = this.#runDownload(record, token)
      .catch((error) => this.#handleRunError(record, token, error))
      .finally(() => {
        if (token.progressTimer) clearInterval(token.progressTimer);
        token.progressTimer = null;
        if (token.prefetch) {
          releasePrefetch(token.prefetch);
          token.prefetch = null;
        }
        if (this.activeTasks.get(record.id) === token) this.activeTasks.delete(record.id);
        this.schedule();
        this.persistNowQuiet();
        this.emitState(true);
        this.updateWatchdog();
      });
  }

  async #runDownload(record, token) {
    if (!record.probed) await this.#prepareDownload(record, token);
    if (token.controller.signal.aborted) throw abortError();

    record.startedAt = record.startedAt || Date.now();
    record.status = STATUS.DOWNLOADING;
    record.phase = "downloading";
    record.retryAt = null;
    record.updatedAt = Date.now();
    token.samples = [];
    token.lastSampleBytes = -1;
    if (!token.progressTimer) {
      token.progressTimer = setInterval(() => this.#tickProgress(record, token), 500);
    }
    this.emitState(true);

    try {
      await this.#downloadChunks(record, token);
    } finally {
      if (token.prefetch) {
        releasePrefetch(token.prefetch);
        token.prefetch = null;
      }
    }
    if (token.controller.signal.aborted) throw abortError();

    if (token.progressTimer) {
      clearInterval(token.progressTimer);
      token.progressTimer = null;
    }
    record.speed = 0;
    record.eta = null;
    await this.#finalizeDownload(record, token);
  }

  #handleRunError(record, token, error) {
    if (token.paused || token.canceled) return;
    if (isAbortError(error) && token.saving) return;
    let failureCode = error?.code || "DOWNLOAD_ERROR";
    if (error?.remoteChanged) failureCode = "REMOTE_CHANGED";
    if (isAbortError(error)) {
      failureCode = "ABORTED";
    }
    record.status = STATUS.FAILED;
    record.phase = null;
    record.error = error?.message || "The download failed.";
    record.failureCode = failureCode;
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.updatedAt = Date.now();
    for (const chunk of record.chunks) {
      if (chunk.status === "downloading" || chunk.status === "retrying") {
        chunk.status = "pending";
        chunk.error = null;
      }
    }
    this.emitState(true);
    this.persistNowQuiet();
    this.#emitFinished(record, false);
    this.updateWatchdog();
  }

  #tickProgress(record, token) {
    if (record.status !== STATUS.DOWNLOADING) return;
    const now = performance.now();
    const bytes = record.downloadedBytes;
    const samples = token.samples;
    if (bytes !== token.lastSampleBytes || samples.length === 0) {
      samples.push({ t: now, bytes });
      token.lastSampleBytes = bytes;
    }
    while (samples.length && now - samples[0].t > 5000) samples.shift();
    if (samples.length >= 2) {
      const first = samples[0];
      const last = samples[samples.length - 1];
      const seconds = (last.t - first.t) / 1000;
      record.speed = seconds > 0 ? Math.max(0, (last.bytes - first.bytes) / seconds) : 0;
    } else {
      record.speed = 0;
    }
    if (record.totalSize !== null && record.totalSize !== undefined) {
      const remaining = Math.max(0, record.totalSize - record.downloadedBytes);
      record.eta = record.speed > 0 ? remaining / record.speed : null;
    } else {
      record.eta = null;
    }
    record.progress = this.#progressFraction(record);
    record.updatedAt = Date.now();
    this.emitState(false);
    this.schedulePersist();
  }

  /* ------------------------------------------------------------------------ */
  /* Probing metadata                                                         */
  /* ------------------------------------------------------------------------ */

  async #prepareDownload(record, token) {
    let failures = 0;
    for (;;) {
      if (token.controller.signal.aborted) throw abortError();
      try {
        const meta = await this.#probe(record, token);
        token.prefetch = meta.prefetch || null;
        await this.#applyProbe(record, meta);
        record.phase = "waiting";
        record.retryAt = null;
        return;
      } catch (error) {
        if (token.prefetch) {
          releasePrefetch(token.prefetch);
          token.prefetch = null;
        }
        if (token.controller.signal.aborted) throw abortError();
        if (isAbortError(error)) throw error;
        const retryable = error instanceof DownloadError ? error.retryable : false;
        if (!retryable || failures >= this.settings.maxRetries) throw error;
        const delay = computeBackoffDelay(
          failures,
          this.settings.retryBaseDelayMs,
          this.settings.retryMaxDelayMs
        );
        failures += 1;
        record.retryCount += 1;
        record.retriesTotal += 1;
        record.retryAt = Date.now() + delay;
        record.phase = "retrying";
        record.error = `${error.message} Retrying…`;
        record.updatedAt = Date.now();
        this.emitState(true);
        await abortableSleep(delay, token.controller.signal);
        if (token.controller.signal.aborted) throw abortError();
        record.retryAt = null;
        record.phase = "probing";
        record.error = null;
      }
    }
  }

  async #probe(record, token) {
    const externalSignal = token.controller.signal;
    const controller = new AbortController();
    let timedOut = null;
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = "Connection timed out.";
        controller.abort(new DOMException("Connection timed out.", "TimeoutError"));
      }, this.settings.connectionTimeoutMs);
    };
    const onAbort = () => controller.abort(abortError());
    externalSignal.addEventListener("abort", onAbort, { once: true });
    if (externalSignal.aborted) onAbort();

    let response = null;
    let handoff = null;
    try {
      arm();
      const options = {
        method: "GET",
        headers: { Range: "bytes=0-0", Accept: "*/*" },
        credentials: "include",
        cache: "no-store",
        redirect: "follow",
        signal: controller.signal
      };
      if (record.referrer) {
        options.referrer = record.referrer;
        options.referrerPolicy = "strict-origin-when-cross-origin";
      }
      const requestUrl = normalizeDownloadUrl(record.url);
      response = await fetch(requestUrl, options);
      clearTimeout(timer);
      timer = null;

      if (externalSignal.aborted) throw abortError();
      const headers = response.headers;
      const encoding = (headers.get("content-encoding") || "").trim().toLowerCase();
      const compressed = Boolean(encoding && encoding !== "identity");
      let size = null;
      let supportsRange = false;

      if (response.status === 206) {
        const range = parseContentRange(headers.get("content-range"));
        if (!range || range.start !== 0) {
          throw new RetryableError("The server returned an invalid byte range.");
        }
        if (compressed) {
          // Range offsets refer to encoded bytes; fetch() decodes them, so fall back to streaming.
          supportsRange = false;
          size = null;
        } else {
          supportsRange = range.total !== null;
          size = range.total;
        }
      } else if (response.status === 200) {
        supportsRange = false;
        size = compressed ? null : parseContentLength(headers.get("content-length"));
      } else if (response.status === 416) {
        const range = parseContentRange(headers.get("content-range"));
        if (range && range.total === 0) {
          supportsRange = true;
          size = 0;
        } else {
          throw new DownloadError(errorMessageForStatus(416), { code: "HTTP_416" });
        }
      } else if (response.status >= 400) {
        throw new DownloadError(errorMessageForStatus(response.status, response.statusText), {
          code: `HTTP_${response.status}`,
          retryable: isRetryableHttpStatus(response.status)
        });
      } else {
        throw new DownloadError(`Unexpected HTTP ${response.status} response while inspecting the file.`, {
          code: `HTTP_${response.status}`
        });
      }

      const finalUrl = response.url || requestUrl;
      const mimeType = (headers.get("content-type") || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
      const disposition = headers.get("content-disposition") || "";
      const filename = resolveFilename({
        preferredName: record.preferredName,
        disposition,
        finalUrl,
        mimeType,
        url: record.url
      });
      if (response.status === 200) {
        // Servers that ignore Range already sent the whole body; reuse it
        // for the single-stream download instead of fetching the file twice.
        handoff = { response, controller, onAbort, signal: externalSignal };
      }
      return {
        size,
        supportsRange,
        finalUrl,
        mimeType,
        filename,
        etag: headers.get("etag") || null,
        serverSha256: expectedSha256FromHeaders(headersToObject(headers)),
        prefetch: handoff
      };
    } catch (error) {
      if (externalSignal.aborted) throw abortError();
      if (error instanceof DownloadError) throw error;
      if (timedOut) throw new RetryableError(timedOut);
      if (error?.name === "AbortError" || error?.name === "TimeoutError") {
        throw new RetryableError("Connection timed out.");
      }
      throw new RetryableError(friendlyNetworkError(error));
    } finally {
      clearTimeout(timer);
      if (!handoff) {
        externalSignal.removeEventListener("abort", onAbort);
        // The probe response body is intentionally discarded unless handed off.
        discardBody(response);
      }
    }
  }

  async #applyProbe(record, meta) {
    const settings = this.settings;
    record.resolvedUrl = meta.finalUrl;
    record.mimeType = meta.mimeType;
    record.filename = meta.filename;
    record.totalSize = meta.size;
    record.supportsRange = meta.supportsRange;
    record.validator = meta.etag || null;
    record.serverSha256 = meta.serverSha256 || null;
    record.probed = true;
    record.chunks = planChunks({
      size: meta.size,
      supportsRange: meta.supportsRange,
      connections: settings.connectionsPerDownload,
      maxChunkSize: settings.maxChunkSizeMb * MB,
      chunkThreshold: settings.chunkThresholdMb * MB
    }).map((chunk) => ({ ...chunk, persisted: 0, error: null }));
    record.totalChunks = record.chunks.length;
    record.downloadedBytes = 0;
    record.retryCount = 0;
    record.retryAt = null;
    record.retryMessage = null;
    record.sha256 = null;
    record.integrity = null;
    record.progress = 0;
    record.updatedAt = Date.now();
    await db.deleteChunksForDownload(record.id).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
  }

  /* ------------------------------------------------------------------------ */
  /* Segment downloading                                                      */
  /* ------------------------------------------------------------------------ */

  async #downloadChunks(record, token) {
    const queue = [];
    for (const chunk of record.chunks) {
      if (isChunkComplete(chunk, record.totalSize)) {
        chunk.status = "completed";
        chunk.error = null;
      } else {
        chunk.status = "pending";
        chunk.error = null;
        queue.push(chunk.index);
      }
    }
    record.downloadedBytes = record.chunks.reduce((sum, chunk) => {
      const length = chunkLength(chunk, record.totalSize);
      return sum + Math.min(chunk.received, length ?? chunk.received);
    }, 0);
    if (!queue.length) return;

    const workerCount = Math.min(Math.max(1, this.settings.connectionsPerDownload), queue.length);
    let fatal = null;
    token.activeWorkers = 0;

    const runWorker = async () => {
      token.activeWorkers += 1;
      try {
        while (!token.controller.signal.aborted && !fatal) {
          const index = queue.shift();
          if (index === undefined) break;
          const chunk = record.chunks[index];
          try {
            await this.#processChunk(record, chunk, token);
          } catch (error) {
            if (error instanceof RangeUnsupportedError) {
              if (!fatal) fatal = error;
              token.controller.abort();
              break;
            }
            if (isAbortError(error) || token.controller.signal.aborted) break;
            if (!fatal) fatal = error;
            token.controller.abort();
            break;
          }
        }
      } finally {
        token.activeWorkers = Math.max(0, token.activeWorkers - 1);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    token.activeWorkers = 0;

    if (fatal) {
      if (fatal instanceof RangeUnsupportedError && !token.paused && !token.canceled) {
        await this.#fallbackToSingleStream(record, token);
        return this.#downloadChunks(record, token);
      }
      throw fatal;
    }
    if (token.controller.signal.aborted) throw abortError();
    if (record.chunks.some((chunk) => !isChunkComplete(chunk, record.totalSize))) {
      throw new DownloadError("Some segments did not finish. Retry the download.", { code: "INCOMPLETE" });
    }
  }

  async #fallbackToSingleStream(record, token) {
    if (token.paused || token.canceled) throw abortError();
    record.supportsRange = false;
    record.chunks = [
      {
        ...defaultChunkState(
          0,
          0,
          record.totalSize === null || record.totalSize === undefined ? null : Math.max(0, record.totalSize - 1)
        ),
        persisted: 0
      }
    ];
    record.totalChunks = 1;
    record.downloadedBytes = 0;
    record.retryCount = 0;
    record.retryAt = null;
    record.retryMessage = null;
    record.updatedAt = Date.now();
    token.controller = new AbortController();
    token.samples = [];
    token.lastSampleBytes = -1;
    await db.deleteChunksForDownload(record.id).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
  }

  async #processChunk(record, chunk, token) {
    let failures = 0;
    for (;;) {
      if (token.controller.signal.aborted) throw abortError();
      if (!record.supportsRange && chunk.received > 0) {
        // Streams without Range support must restart from byte 0 after a pause or crash.
        await db.deleteChunk(record.id, chunk.index).catch(() => {});
        chunk.received = 0;
        chunk.persisted = 0;
        record.downloadedBytes = 0;
      }
      const length = chunkLength(chunk, record.totalSize);
      if (length !== null && chunk.received >= length) {
        chunk.status = "completed";
        chunk.error = null;
        return;
      }
      const before = chunk.received;
      chunk.status = "downloading";
      chunk.error = null;
      record.phase = "downloading";

      try {
        const finished = await this.#fetchChunk(record, chunk, token);
        if (!finished) throw new RetryableError("The connection closed before the segment finished.");
        chunk.status = "completed";
        chunk.error = null;
        chunk.persisted = chunk.received;
        record.retryAt = null;
        record.updatedAt = Date.now();
        this.emitState(false);
        return;
      } catch (error) {
        if (token.controller.signal.aborted) throw abortError();
        if (error instanceof RangeUnsupportedError || error instanceof NonRetryableError) throw error;
        const retryable = error instanceof DownloadError ? error.retryable : true;
        if (!retryable) throw error;

        if (chunk.received > before) failures = 0;
        if (failures >= this.settings.maxRetries) {
          chunk.status = "failed";
          chunk.error = error.message;
          const attempts = this.settings.maxRetries;
          const prefix = attempts > 0 ? `after ${attempts} ${attempts === 1 ? "retry" : "retries"}` : "without retry";
          throw new DownloadError(`Segment ${chunk.index + 1} failed ${prefix}: ${error.message}`, {
            code: "CHUNK_RETRIES_EXHAUSTED"
          });
        }

        const delay = computeBackoffDelay(
          failures,
          this.settings.retryBaseDelayMs,
          this.settings.retryMaxDelayMs
        );
        failures += 1;
        chunk.status = "retrying";
        chunk.error = error.message;
        record.retryCount += 1;
        record.retriesTotal += 1;
        record.retryAt = Date.now() + delay;
        record.phase = "retrying";
        record.updatedAt = Date.now();
        this.emitState(false);
        await abortableSleep(delay, token.controller.signal);
        if (token.controller.signal.aborted) throw abortError();
        record.retryAt = null;
        record.phase = "downloading";

        if (!record.supportsRange) {
          // A stream without Range support cannot resume in the middle: restart it from byte 0.
          await db.deleteChunk(record.id, chunk.index).catch(() => {});
          chunk.received = 0;
          chunk.persisted = 0;
          record.downloadedBytes = 0;
        }
      }
    }
  }

  async #fetchChunk(record, chunk, token) {
    const externalSignal = token.controller.signal;
    const length = chunkLength(chunk, record.totalSize);
    if (length !== null && chunk.received >= length) return true;
    if (chunk.end !== null && chunk.end !== undefined && chunk.start + chunk.received > chunk.end) return true;

    const requestStart = record.supportsRange ? chunk.start + chunk.received : 0;
    const headers = { Accept: "*/*" };
    if (record.supportsRange) {
      headers.Range = `bytes=${requestStart}-${chunk.end !== null && chunk.end !== undefined ? chunk.end : ""}`;
    }

    if (externalSignal.aborted) {
      if (token.prefetch) {
        releasePrefetch(token.prefetch);
        token.prefetch = null;
      }
      throw abortError();
    }
    let prefetch = null;
    if (!record.supportsRange && chunk.index === 0 && chunk.received === 0 && token.prefetch) {
      prefetch = token.prefetch;
      token.prefetch = null;
    }
    const controller = prefetch ? prefetch.controller : new AbortController();
    const onAbort = prefetch ? prefetch.onAbort : () => controller.abort(abortError());
    if (!prefetch) {
      externalSignal.addEventListener("abort", onAbort, { once: true });
      if (externalSignal.aborted) onAbort();
    }
    let timedOut = null;
    let response = null;
    let reader = null;
    let parts = [];
    let pendingBytes = 0;
    let lastFlush = Date.now();
    let flushChain = Promise.resolve();
    let pendingFlushes = 0;
    let writeError = null;
    const idle = createIdleTimeout(this.settings.connectionTimeoutMs, (message) => {
      timedOut = message;
      controller.abort(new DOMException(message, "TimeoutError"));
    });

    const enqueueFlush = () => {
      if (!pendingBytes) return flushChain;
      const piece = new Blob(parts);
      const targetReceived = chunk.received;
      parts = [];
      pendingBytes = 0;
      lastFlush = Date.now();
      pendingFlushes += 1;
      flushChain = flushChain.then(async () => {
        try {
          if (!writeError) {
            await db.appendChunk(record.id, chunk.index, piece);
            chunk.persisted = targetReceived;
          }
        } catch (error) {
          if (!writeError) {
            writeError = new NonRetryableError(
              `Could not store downloaded data: ${error?.message || error}`,
              "STORAGE_ERROR"
            );
          }
        } finally {
          pendingFlushes -= 1;
        }
      });
      return flushChain;
    };

    const flushPending = async () => {
      enqueueFlush();
      await flushChain;
      if (writeError) throw writeError;
    };

    try {
      if (prefetch) {
        response = prefetch.response;
        prefetch = null;
        idle.start("The connection stalled.");
      } else {
        idle.start("Connection timed out.");
        const options = {
          method: "GET",
          headers,
          credentials: "include",
          cache: "no-store",
          redirect: "follow",
          signal: controller.signal
        };
        if (record.referrer) {
          options.referrer = record.referrer;
          options.referrerPolicy = "strict-origin-when-cross-origin";
        }
        response = await fetch(record.resolvedUrl || record.url, options);
        idle.start("The connection stalled.");
      }
      if (externalSignal.aborted) throw abortError();

      if (record.supportsRange) {
        if (response.status === 200) {
          discardBody(response);
          throw new RangeUnsupportedError();
        }
        if (response.status !== 206) {
          discardBody(response);
          if (response.status >= 400) throw this.#httpError(response);
          throw new RetryableError(`Unexpected HTTP ${response.status} response while fetching a segment.`);
        }
        const range = parseContentRange(response.headers.get("content-range"));
        if (!range || range.start !== requestStart) {
          discardBody(response);
          throw new RetryableError("The server returned an invalid byte range.");
        }
        if (record.totalSize !== null && range.total !== null && range.total !== record.totalSize) {
          discardBody(response);
          throw new NonRetryableError(
            "The file changed on the server during the download. Retry to start it again.",
            "REMOTE_CHANGED",
            { remoteChanged: true }
          );
        }
        const etag = response.headers.get("etag");
        if (record.validator && etag && etag !== record.validator) {
          discardBody(response);
          throw new NonRetryableError(
            "The file changed on the server during the download. Retry to start it again.",
            "REMOTE_CHANGED",
            { remoteChanged: true }
          );
        }
      } else {
        if (response.status >= 400) throw this.#httpError(response);
        if (response.status !== 200) {
          discardBody(response);
          throw new RetryableError(`Unexpected HTTP ${response.status} response while downloading.`);
        }
      }

      if (!response.body) {
        throw new RetryableError("The response did not include a readable body.");
      }
      reader = response.body.getReader();

      for (;;) {
        if (externalSignal.aborted) throw abortError();
        if (writeError) throw writeError;
        const { done, value } = await reader.read();
        idle.touch();
        if (externalSignal.aborted) throw abortError();
        if (done) {
          reader = null;
          break;
        }
        if (!value || value.byteLength === 0) continue;

        let bytes = value;
        if (length !== null) {
          const remaining = length - chunk.received;
          if (remaining <= 0) {
            try {
              await reader.cancel();
            } catch {
              // Ignore cancellation errors.
            }
            reader = null;
            break;
          }
          if (bytes.byteLength > remaining) bytes = bytes.subarray(0, remaining);
        }
        parts.push(bytes);
        pendingBytes += bytes.byteLength;
        chunk.received += bytes.byteLength;
        record.downloadedBytes += bytes.byteLength;

        if (
          pendingBytes >= STREAM_FLUSH_BYTES ||
          (pendingBytes > 0 && Date.now() - lastFlush >= STREAM_FLUSH_INTERVAL_MS)
        ) {
          const chain = enqueueFlush();
          if (pendingFlushes >= MAX_PENDING_FLUSHES) {
            await chain;
            if (writeError) throw writeError;
          }
        }
        if (length !== null && chunk.received >= length) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation errors.
          }
          reader = null;
          break;
        }
      }

      await flushPending();
      if (length !== null) return chunk.received >= length;

      if (record.totalSize === null || record.totalSize === undefined) {
        record.totalSize = (chunk.start || 0) + chunk.received;
      }
      return true;
    } catch (error) {
      // Let queued writes settle so chunk.persisted/chunk.received stay aligned.
      await flushChain;
      if (writeError) throw writeError;
      if (
        pendingBytes > 0 &&
        !(error instanceof RangeUnsupportedError) &&
        !(error instanceof NonRetryableError)
      ) {
        try {
          await flushPending();
        } catch (flushError) {
          throw flushError;
        }
      }
      if (externalSignal.aborted) throw abortError();
      if (timedOut) throw new RetryableError(timedOut);
      if (error instanceof RangeUnsupportedError) throw error;
      if (error instanceof DownloadError) throw error;
      if (error?.name === "AbortError" || error?.name === "TimeoutError") {
        throw new RetryableError("Connection timed out.");
      }
      throw new RetryableError(friendlyNetworkError(error));
    } finally {
      idle.stop();
      externalSignal.removeEventListener("abort", onAbort);
      await flushChain;
      if (prefetch) releasePrefetch(prefetch);
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          // The stream may already be closed.
        }
      } else if (response?.body) {
        discardBody(response);
      }
    }
  }

  #httpError(response) {
    const status = response.status;
    return new DownloadError(errorMessageForStatus(status, response.statusText), {
      code: `HTTP_${status}`,
      retryable: isRetryableHttpStatus(status)
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Verification, merging and saving                                          */
  /* ------------------------------------------------------------------------ */

  async #finalizeDownload(record, token) {
    if (token.controller.signal.aborted) throw abortError();
    if (record.chunks.some((chunk) => !isChunkComplete(chunk, record.totalSize))) {
      throw new DownloadError("The download is incomplete. Retry to continue.", { code: "INCOMPLETE" });
    }

    record.status = STATUS.MERGING;
    record.phase = "verifying";
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.updatedAt = Date.now();
    this.emitState(true);

    const stored = await db.getChunks(record.id);
    const byIndex = new Map(stored.map((entry) => [entry.index, entry]));
    const hasher = new Sha256();

    for (const chunk of record.chunks) {
      if (token.controller.signal.aborted) throw abortError();
      const entry = byIndex.get(chunk.index);
      const length = chunkLength(chunk, record.totalSize);
      if (!entry?.blob) {
        throw new DownloadError("Downloaded data is missing. Retry the download to fetch it again.", {
          code: "CHUNK_MISSING"
        });
      }
      if (length !== null && entry.blob.size < length) {
        throw new DownloadError("Downloaded data is incomplete. Retry the download to fetch it again.", {
          code: "CHUNK_INCOMPLETE"
        });
      }
      const expectedSize = length === null ? entry.blob.size : length;
      for (let offset = 0; offset < expectedSize; offset += HASH_SLICE_BYTES) {
        const slice = entry.blob.slice(offset, Math.min(expectedSize, offset + HASH_SLICE_BYTES));
        hasher.update(new Uint8Array(await slice.arrayBuffer()));
        if (token.controller.signal.aborted) throw abortError();
      }
    }

    const digest = hasher.hex();
    record.sha256 = digest;
    const expected = record.expectedSha256 || record.serverSha256 || null;
    if (expected && expected !== digest) {
      record.integrity = "mismatch";
      throw new DownloadError(
        `SHA-256 verification failed. The file hashes to ${shortHash(digest)}, which does not match the expected ${shortHash(expected)}.`,
        { code: "CHECKSUM_MISMATCH" }
      );
    }
    record.integrity = expected ? "verified" : "computed";

    if (record.totalSize !== null && record.totalSize !== undefined) {
      record.downloadedBytes = record.totalSize;
    } else if (record.chunks.length) {
      record.downloadedBytes = record.chunks.reduce((sum, chunk) => sum + (chunk.received || 0), 0);
      record.totalSize = record.downloadedBytes;
    } else {
      record.totalSize = 0;
      record.downloadedBytes = 0;
    }
    record.progress = 1;
    record.updatedAt = Date.now();

    const pathInfo = buildSavePath({
      filename: record.filename,
      settings: this.settings,
      url: record.url,
      date: new Date(record.createdAt)
    });
    record.saveName = pathInfo.filename;
    record.folder = pathInfo.folder;
    record.relativePath = pathInfo.relativePath;

    record.phase = "preparing-save";
    await this.persistNowQuiet();
    this.emitState(true);

    const useCustom = Boolean(this.settings.useCustomDirectory && this.settings.customDirectoryName);
    const baseMessage = {
      type: "ASSEMBLE_AND_SAVE",
      downloadId: record.id,
      filename: pathInfo.filename,
      folder: pathInfo.folder,
      relativePath: pathInfo.relativePath,
      mimeType: record.mimeType || "application/octet-stream",
      conflictAction: this.settings.conflictAction
    };

    let response = await this.#tryOffscreen({ ...baseMessage, mode: useCustom ? "custom" : "downloads" });
    if (useCustom && !response?.ok) {
      record.note = "Custom folder was unavailable, so the file was saved to Chrome's Downloads folder instead.";
      response = await this.#tryOffscreen({ ...baseMessage, mode: "downloads" });
    }
    if (!response?.ok) {
      throw new DownloadError(`Could not prepare the file for saving: ${response?.error || "unknown error"}`, {
        code: "SAVE_PREP_FAILED"
      });
    }

    if (response.mode === "custom") {
      await this.#completeCustomSave(record, response, pathInfo);
      return;
    }

    const objectUrl = response.objectUrl;
    if (!objectUrl) {
      throw new DownloadError("Could not prepare the file for saving.", { code: "SAVE_PREP_FAILED" });
    }
    if (token.controller.signal.aborted) {
      revokeObjectUrl(objectUrl);
      throw abortError();
    }

    let chromePath = {
      filename: response.filename || pathInfo.filename,
      folder: pathInfo.folder,
      relativePath: response.relativePath || pathInfo.relativePath
    };
    if (this.settings.conflictAction === "uniquify") {
      chromePath = await this.#uniqueChromePath(record, pathInfo);
      if (token.controller.signal.aborted) {
        revokeObjectUrl(objectUrl);
        throw abortError();
      }
    }

    token.saving = true;
    record.status = STATUS.SAVING;
    record.phase = "saving";
    record.objectUrl = objectUrl;
    record.saveName = chromePath.filename;
    record.folder = chromePath.folder;
    record.relativePath = chromePath.relativePath;
    record.updatedAt = Date.now();
    this.emitState(true);
    await this.persistNowQuiet();

    let chromeId;
    try {
      chromeId = await chrome.downloads.download({
        url: objectUrl,
        filename: record.relativePath,
        conflictAction: this.settings.conflictAction === "overwrite" ? "overwrite" : "uniquify",
        saveAs: this.settings.conflictAction === "prompt"
      });
    } catch (error) {
      record.objectUrl = null;
      revokeObjectUrl(objectUrl);
      throw new DownloadError(`Could not start saving the file: ${error?.message || error}`, {
        code: "SAVE_START_FAILED"
      });
    }
    if (typeof chromeId !== "number") {
      record.objectUrl = null;
      revokeObjectUrl(objectUrl);
      throw new DownloadError("Chrome rejected the download request.", { code: "SAVE_START_FAILED" });
    }

    record.chromeDownloadId = chromeId;
    record.customDirectory = false;
    record.objectUrl = response.objectUrl;
    await this.persistNow();
    this.emitState(true);
    this.updateWatchdog();

    try {
      const [item] = await chrome.downloads.search({ id: chromeId });
      if (item?.state === "complete") await this.#completeChromeSave(record, item);
      else if (item?.state === "interrupted") await this.#interruptChromeSave(record, item);
    } catch {
      // The onChanged listener (or the watchdog) will reconcile the final state.
    }
  }

  async #withSaveNamingLock(task) {
    const previous = this.saveNamingChain;
    let release;
    const lock = new Promise((resolve) => {
      release = resolve;
    });
    this.saveNamingChain = lock;
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  }

  async #uniqueChromePath(record, pathInfo) {
    return this.#withSaveNamingLock(async () => {
      const folder = pathInfo.folder || "";
      const folderLower = folder.toLowerCase();
      const existing = new Set();
      for (const other of this.downloads.values()) {
        if (other.id === record.id || !other.relativePath) continue;
        if (![STATUS.COMPLETED, STATUS.SAVING, STATUS.MERGING].includes(other.status)) continue;
        if (String(other.folder || "").toLowerCase() !== folderLower) continue;
        existing.add(baseName(other.relativePath).toLowerCase());
      }
      try {
        const items = await chrome.downloads.search({ exists: true });
        const marker = folderLower ? `/${folderLower}/` : null;
        for (const item of items || []) {
          if (!item?.filename) continue;
          const normalized = String(item.filename).replace(/\\/g, "/").toLowerCase();
          if (marker && !normalized.includes(marker)) continue;
          existing.add(baseName(normalized));
        }
      } catch {
        // History lookup is best-effort.
      }
      let filename = pathInfo.filename;
      if (existing.has(filename.toLowerCase())) {
        for (let index = 1; index < 10000; index += 1) {
          const candidate = numberedFilename(pathInfo.filename, index);
          if (!existing.has(candidate.toLowerCase())) {
            filename = candidate;
            break;
          }
        }
      }
      const relativePath = folder ? `${folder}/${filename}` : filename;
      record.saveName = filename;
      record.folder = folder;
      record.relativePath = relativePath;
      return { filename, folder, relativePath };
    });
  }

  async #tryOffscreen(message) {
    try {
      return await offscreenRequest(message);
    } catch (error) {
      return { ok: false, error: error?.message || String(error), code: "OFFSCREEN_ERROR" };
    }
  }

  async #completeCustomSave(record, response, pathInfo) {
    if (record.status === STATUS.COMPLETED || record.status === STATUS.CANCELLED) return;
    record.chromeDownloadId = null;
    record.objectUrl = null;
    record.customDirectory = true;
    record.saveName = response.filename || pathInfo.filename;
    record.folder = response.folder ?? pathInfo.folder;
    record.relativePath = response.relativePath || pathInfo.relativePath;
    record.savedPath = `${this.settings.customDirectoryName || "Custom folder"}/${record.relativePath}`;
    if (Number.isFinite(response.size)) {
      if (record.totalSize === null) record.totalSize = response.size;
      record.downloadedBytes = record.totalSize ?? response.size;
    }
    record.status = STATUS.COMPLETED;
    record.phase = null;
    record.error = null;
    record.failureCode = null;
    record.completedAt = Date.now();
    record.updatedAt = Date.now();
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.progress = 1;
    this.#emitFinished(record, true);
    await db.deleteChunksForDownload(record.id).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
  }

  async #completeChromeSave(record, item) {
    if (record.status === STATUS.COMPLETED || record.status === STATUS.CANCELLED) return;
    record.chromeDownloadId = item.id ?? record.chromeDownloadId;
    if (item.filename) {
      record.savedPath = item.filename;
      record.filename = baseName(item.filename) || record.filename;
    }
    if (Number.isFinite(item.fileSize) && item.fileSize >= 0) {
      if (record.totalSize === null) record.totalSize = item.fileSize;
    }
    if (record.totalSize !== null) record.downloadedBytes = record.totalSize;
    record.status = STATUS.COMPLETED;
    record.phase = null;
    record.customDirectory = false;
    record.error = null;
    record.failureCode = null;
    record.completedAt = Date.now();
    record.updatedAt = Date.now();
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.progress = 1;
    this.#emitFinished(record, true);
    const objectUrl = record.objectUrl;
    record.objectUrl = null;
    await db.deleteChunksForDownload(record.id).catch(() => {});
    await db.deleteHandle(`custom:${record.id}`).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
    if (objectUrl) revokeObjectUrl(objectUrl);
    this.updateWatchdog();
    this.schedule();
  }

  async #interruptChromeSave(record, item) {
    if (record.status !== STATUS.SAVING) return;
    const code = item?.error || "UNKNOWN";
    const objectUrl = record.objectUrl;
    record.objectUrl = null;
    if (objectUrl) revokeObjectUrl(objectUrl);
    record.updatedAt = Date.now();
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    if (code === "USER_CANCELED") {
      await db.deleteChunksForDownload(record.id).catch(() => {});
      record.status = STATUS.CANCELLED;
      record.phase = null;
      record.error = null;
      record.failureCode = null;
      record.completedAt = Date.now();
      record.probed = false;
      record.chunks = [];
      record.sha256 = null;
      record.integrity = null;
      record.customDirectory = false;
      record.progress = this.#progressFraction(record);
      await this.persistNowQuiet();
      this.emitState(true);
      this.updateWatchdog();
      this.schedule();
      return;
    }
    record.status = STATUS.FAILED;
    record.phase = null;
    record.failureCode = "SAVE_INTERRUPTED";
    record.error = `The file could not be saved. ${friendlyChromeDownloadError(code)}`;
    // The complete segments are still in IndexedDB, so a retry only needs to save again.
    record.chunks.forEach((chunk) => {
      chunk.status = "completed";
    });
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    this.#emitFinished(record, false);
  }

  async reconcileSavingDownloads() {
    for (const record of [...this.downloads.values()]) {
      if (record.status !== STATUS.SAVING) continue;
      if (this.activeTasks.has(record.id)) continue;
      if (record.chromeDownloadId === null) {
        record.status = STATUS.QUEUED;
        record.phase = "queued";
        continue;
      }
      let item = null;
      try {
        [item] = await chrome.downloads.search({ id: record.chromeDownloadId });
      } catch {
        item = null;
      }
      if (!item) {
        record.status = STATUS.FAILED;
        record.phase = null;
        record.failureCode = "SAVE_LOST";
        record.error = "The browser lost track of the save operation. Retry to save the file again.";
        record.speed = 0;
        record.eta = null;
        record.updatedAt = Date.now();
        record.chunks.forEach((chunk) => {
          chunk.status = "completed";
        });
        await this.persistNowQuiet();
        this.emitState(true);
        this.#emitFinished(record, false);
        continue;
      }
      if (item.state === "complete") await this.#completeChromeSave(record, item);
      else if (item.state === "interrupted") await this.#interruptChromeSave(record, item);
      else if (item.filename) record.savedPath = item.filename;
    }
  }

  async handleChromeDownloadChanged(delta) {
    await this.init();
    if (!delta || typeof delta.id !== "number") return;
    for (const record of [...this.downloads.values()]) {
      if (record.status !== STATUS.SAVING || record.chromeDownloadId !== delta.id) continue;
      const state = delta.state?.current;
      if (state !== "complete" && state !== "interrupted" && !delta.filename) continue;
      let item = null;
      try {
        [item] = await chrome.downloads.search({ id: delta.id });
      } catch {
        continue;
      }
      if (!item) continue;
      if (item.state === "complete") await this.#completeChromeSave(record, item);
      else if (item.state === "interrupted") await this.#interruptChromeSave(record, item);
      else if (delta.filename?.current) record.savedPath = item.filename;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* User controls                                                            */
  /* ------------------------------------------------------------------------ */

  async pauseDownload(id) {
    await this.init();
    const record = this.downloads.get(id);
    if (!record) throw new Error("Download not found.");
    const token = this.activeTasks.get(id);
    if (record.status === STATUS.PAUSED) return this.publicDownload(record);
    if (record.status === STATUS.QUEUED && !token) {
      record.status = STATUS.PAUSED;
      record.phase = "paused";
      record.retryAt = null;
      record.updatedAt = Date.now();
      await this.persistNowQuiet();
      this.emitState(true);
      this.updateWatchdog();
      this.schedule();
      return this.publicDownload(record);
    }
    if (record.status === STATUS.SAVING || token?.saving) {
      throw new Error("The file is already being handed to Chrome and can no longer be paused. Cancel it instead.");
    }
    if (!token || (record.status !== STATUS.DOWNLOADING && record.status !== STATUS.MERGING)) {
      throw new Error("This download is not running.");
    }

    token.paused = true;
    record.status = STATUS.PAUSED;
    record.phase = "paused";
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.error = null;
    record.updatedAt = Date.now();
    token.controller.abort();
    await token.done;
    if (record.status === STATUS.COMPLETED) return this.publicDownload(record);

    for (const chunk of record.chunks) {
      if (chunk.status !== "completed") {
        chunk.status = "pending";
        chunk.error = null;
      }
    }
    record.downloadedBytes = record.chunks.reduce((sum, chunk) => {
      const length = chunkLength(chunk, record.totalSize);
      return sum + Math.min(chunk.received, length ?? chunk.received);
    }, 0);
    record.status = STATUS.PAUSED;
    record.phase = "paused";
    record.progress = this.#progressFraction(record);
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    return this.publicDownload(record);
  }

  async resumeDownload(id) {
    await this.init();
    const record = this.downloads.get(id);
    if (!record) throw new Error("Download not found.");
    if (record.status === STATUS.PAUSED) {
      record.status = STATUS.QUEUED;
      record.phase = "queued";
      record.retryAt = null;
      record.error = null;
      record.failureCode = null;
      record.updatedAt = Date.now();
      await this.persistNowQuiet();
      this.emitState(true);
      this.updateWatchdog();
      this.schedule();
    }
    return this.publicDownload(record);
  }

  async pauseAll() {
    await this.init();
    const ids = [...this.downloads.values()]
      .filter((record) => record.status === STATUS.QUEUED || record.status === STATUS.DOWNLOADING || record.status === STATUS.MERGING)
      .map((record) => record.id);
    const results = await Promise.allSettled(ids.map((id) => this.pauseDownload(id)));
    return { paused: results.filter((result) => result.status === "fulfilled").length, errors: results.filter((r) => r.status === "rejected").length };
  }

  async resumeAll() {
    await this.init();
    const ids = [...this.downloads.values()].filter((record) => record.status === STATUS.PAUSED).map((record) => record.id);
    for (const id of ids) await this.resumeDownload(id);
    return { resumed: ids.length };
  }

  async cancelDownload(id) {
    await this.init();
    const record = this.downloads.get(id);
    if (!record) throw new Error("Download not found.");
    const token = this.activeTasks.get(id);

    if (record.status === STATUS.COMPLETED) throw new Error("Completed downloads cannot be canceled. Remove the record instead.");
    if (record.status === STATUS.CANCELLED) return this.publicDownload(record);

    if (record.status === STATUS.SAVING || token?.saving) {
      const chromeId = record.chromeDownloadId;
      if (chromeId === null) throw new Error("The save is still starting. Try again in a moment.");
      try {
        await chrome.downloads.cancel(chromeId);
      } catch {
        // The item may have finished or been removed already; reconcile below.
      }
      let item = null;
      try {
        [item] = await chrome.downloads.search({ id: chromeId });
      } catch {
        item = null;
      }
      if (item?.state === "complete") {
        await this.#completeChromeSave(record, item);
        return this.publicDownload(record);
      }
      await this.#markCancelled(record);
      return this.publicDownload(record);
    }

    if (token && (record.status === STATUS.DOWNLOADING || record.status === STATUS.MERGING || record.status === STATUS.QUEUED)) {
      token.canceled = true;
      record.status = STATUS.CANCELLED;
      record.phase = null;
      record.speed = 0;
      record.eta = null;
      record.retryAt = null;
      record.updatedAt = Date.now();
      token.controller.abort();
      await token.done;
    }
    await this.#markCancelled(record);
    return this.publicDownload(record);
  }

  async #markCancelled(record) {
    if (record.status === STATUS.COMPLETED) return;
    record.status = STATUS.CANCELLED;
    record.phase = null;
    record.speed = 0;
    record.eta = null;
    record.retryAt = null;
    record.error = null;
    record.failureCode = null;
    record.completedAt = Date.now();
    record.updatedAt = Date.now();
    record.probed = false;
    record.chunks = [];
    record.chromeDownloadId = null;
    record.customDirectory = false;
    record.objectUrl = null;
    record.saveName = null;
    record.savedPath = null;
    record.note = null;
    record.sha256 = null;
    record.integrity = null;
    record.progress = this.#progressFraction(record);
    await db.deleteChunksForDownload(record.id).catch(() => {});
    await db.deleteHandle(`custom:${record.id}`).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
  }

  async retryDownload(id) {
    await this.init();
    const record = this.downloads.get(id);
    if (!record) throw new Error("Download not found.");
    if (this.activeTasks.has(id) || record.status === STATUS.DOWNLOADING || record.status === STATUS.MERGING || record.status === STATUS.SAVING) {
      throw new Error("This download is already active.");
    }
    if (record.status !== STATUS.FAILED && record.status !== STATUS.CANCELLED) {
      throw new Error("Only failed or canceled downloads can be retried.");
    }

    const oldObjectUrl = record.objectUrl;
    record.objectUrl = null;
    if (oldObjectUrl) revokeObjectUrl(oldObjectUrl);

    const resetSegmentsOnly =
      record.probed &&
      ["CHECKSUM_MISMATCH", "CHUNK_MISSING", "CHUNK_INCOMPLETE"].includes(record.failureCode);
    // A zero-byte file legitimately has no segments; keep its probed plan.
    const emptyFile = record.probed && record.totalSize === 0 && record.chunks.length === 0;
    const needsFreshStart =
      !resetSegmentsOnly &&
      !(emptyFile && record.failureCode !== "CHECKSUM_MISMATCH") &&
      (record.status === STATUS.CANCELLED ||
        !record.probed ||
        ["REMOTE_CHANGED", "CANCELED"].includes(record.failureCode) ||
        !record.chunks.length);

    if (resetSegmentsOnly) {
      for (const chunk of record.chunks) {
        chunk.received = 0;
        chunk.persisted = 0;
        chunk.status = "pending";
        chunk.error = null;
      }
      record.downloadedBytes = 0;
      record.sha256 = null;
      record.integrity = null;
      await db.deleteChunksForDownload(record.id).catch(() => {});
    } else if (needsFreshStart) {
      record.probed = false;
      record.chunks = [];
      record.supportsRange = null;
      record.totalSize = null;
      record.totalChunks = 0;
      record.downloadedBytes = 0;
      record.sha256 = null;
      record.integrity = null;
      record.validator = null;
      record.resolvedUrl = null;
      await db.deleteChunksForDownload(record.id).catch(() => {});
      await db.deleteHandle(`custom:${record.id}`).catch(() => {});
    } else {
      for (const chunk of record.chunks) {
        if (chunk.status !== "completed") {
          chunk.status = "pending";
          chunk.error = null;
        } else {
          chunk.error = null;
        }
      }
      record.downloadedBytes = record.chunks.reduce((sum, chunk) => {
        const length = chunkLength(chunk, record.totalSize);
        return sum + Math.min(chunk.received, length ?? chunk.received);
      }, 0);
    }

    record.status = STATUS.QUEUED;
    record.phase = "queued";
    record.error = null;
    record.failureCode = null;
    record.retryCount = 0;
    record.retryAt = null;
    record.speed = 0;
    record.eta = null;
    record.completedAt = null;
    record.chromeDownloadId = null;
    record.customDirectory = false;
    record.note = null;
    record.updatedAt = Date.now();
    record.progress = this.#progressFraction(record);
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    return this.publicDownload(record);
  }

  async removeDownload(id) {
    await this.init();
    const record = this.downloads.get(id);
    if (!record) return { ok: true };
    const token = this.activeTasks.get(id);
    if (RUNNING_STATUSES.has(record.status) || record.status === STATUS.QUEUED || record.status === STATUS.PAUSED) {
      if (token && record.status !== STATUS.SAVING) {
        token.canceled = true;
        token.controller.abort();
        await token.done;
      } else if (record.status === STATUS.SAVING || token?.saving) {
        await this.cancelDownload(id).catch(() => {});
      } else {
        await this.#markCancelled(record);
      }
    }
    const current = this.downloads.get(id);
    if (current?.objectUrl) revokeObjectUrl(current.objectUrl);
    this.downloads.delete(id);
    await db.deleteChunksForDownload(id).catch(() => {});
    await db.deleteHandle(`custom:${id}`).catch(() => {});
    await this.persistNowQuiet();
    this.emitState(true);
    this.updateWatchdog();
    this.schedule();
    return { ok: true };
  }

  async clearFinished() {
    await this.init();
    const ids = [...this.downloads.values()]
      .filter((record) => record.status === STATUS.COMPLETED || record.status === STATUS.FAILED || record.status === STATUS.CANCELLED)
      .map((record) => record.id);
    for (const id of ids) {
      await this.removeDownload(id);
    }
    return { removed: ids.length };
  }

  getRecord(id) {
    return this.downloads.get(id) || null;
  }

  findSavingByObjectUrl(url) {
    if (!url) return null;
    for (const record of this.downloads.values()) {
      if (record.status === STATUS.SAVING && record.objectUrl === url) return record;
    }
    return null;
  }
}


