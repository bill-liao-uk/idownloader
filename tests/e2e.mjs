import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(ROOT, ".cache", "chrome");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      const candidates = [
        path.join(cache, dir, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(cache, dir, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(cache, dir, "chrome-linux64", "chrome"),
        path.join(cache, dir, "chrome-win64", "chrome.exe")
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error(
    "Chrome for Testing was not found. Run: npx @puppeteer/browsers install chrome@stable --path .cache"
  );
}

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const sha256Base64 = (data) => createHash("sha256").update(data).digest("base64");

function parseRangeHeader(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!match || size <= 0) return null;
  let start;
  let end;
  if (match[1] === "" && match[2] === "") return null;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(size - 1, Number(match[2]));
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return null;
  return { start, end };
}

function startServer() {
  const files = new Map();
  const requests = [];
  const addFile = (route, options = {}) => {
    const size = options.size ?? 0;
    const data = options.data || randomBytes(size);
    const file = {
      route,
      data,
      size: data.length,
      contentType: options.contentType || "application/octet-stream",
      etag: options.etag || `"${sha256Hex(data).slice(0, 16)}"`,
      noRange: Boolean(options.noRange),
      fakeRange: Boolean(options.fakeRange),
      noLength: Boolean(options.noLength),
      throttleMs: options.throttleMs || 0,
      sliceSize: options.sliceSize || 32 * 1024,
      failRemaining: options.failRangeFirst || 0,
      extraHeaders: {},
      ...options
    };
    if (options.digest === "good") {
      file.extraHeaders["Repr-Digest"] = `sha-256=:${sha256Base64(data)}:`;
    }
    if (options.digest === "bad") {
      file.extraHeaders["x-checksum-sha256"] = "0".repeat(64);
    }
    files.set(route, file);
    return file;
  };

  const chunked = addFile("/files/chunked.bin", { size: 6 * MB, etag: '"chunked-v1"' });
  addFile("/files/slow.bin", {
    size: 4 * MB,
    etag: '"slow-v1"',
    throttleMs: 50,
    sliceSize: 32 * 1024
  });
  addFile("/files/restart.bin", {
    size: 4 * MB,
    etag: '"restart-v1"',
    throttleMs: 55,
    sliceSize: 24 * 1024
  });
  addFile("/files/flaky.bin", { size: 2 * MB, etag: '"flaky-v1"', failRangeFirst: 2 });
  addFile("/files/bounce.bin", { size: 1 * MB, etag: '"bounce-v1"', failRangeFirst: 3 });
  addFile("/files/norange.bin", { size: 1 * MB, noRange: true });
  addFile("/files/fakerange.bin", { size: 1.5 * MB, fakeRange: true });
  addFile("/files/mismatch.bin", { size: 300 * 1024 });
  addFile("/files/baddigest.bin", { size: 300 * 1024, digest: "bad" });
  addFile("/files/digest.bin", { size: 300 * 1024, digest: "good" });
  addFile("/files/dup.bin", { size: 200 * 1024 });
  addFile("/files/empty.bin", { size: 0 });
  addFile("/files/unknown.bin", { size: 400 * 1024, noRange: true, noLength: true });
  const linkTarget = addFile("/files/link-target.zip", {
    size: 128 * 1024,
    contentType: "application/zip"
  });

  function log(pathname, req, status) {
    requests.push({ path: pathname, range: req.headers.range || null, status, at: Date.now() });
  }

  function streamThrottled(req, res, file, start, end) {
    let offset = start;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    res.on("close", cleanup);
    req.on("aborted", cleanup);
    const pump = () => {
      if (res.destroyed || res.writableEnded) return;
      if (offset > end) {
        res.end();
        return;
      }
      const next = Math.min(end + 1, offset + file.sliceSize);
      res.write(file.data.subarray(offset, next));
      offset = next;
      if (offset > end) {
        res.end();
        return;
      }
      timer = setTimeout(pump, file.throttleMs);
    };
    pump();
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname;
    if (pathname === "/page.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><meta charset="utf-8"><title>E2E Page</title></head><body>` +
          `<h1>E2E Page</h1>` +
          `<a id="dl-link" href="/files/link-target.zip">Download target</a>` +
          `<a id="plain-link" href="/page.html">Plain link</a>` +
          `</body></html>`
      );
      return;
    }
    const file = files.get(pathname);
    if (!file) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }

    const rangeHeader = req.headers.range || null;
    const baseHeaders = {
      "Content-Type": file.contentType,
      "Accept-Ranges": file.noRange ? "none" : "bytes",
      ...file.extraHeaders
    };
    if (file.etag) baseHeaders.ETag = file.etag;

    if (file.failRemaining > 0 && rangeHeader && rangeHeader !== "bytes=0-0") {
      file.failRemaining -= 1;
      log(pathname, req, 503);
      res.writeHead(503, { "Content-Type": "text/plain", ...file.extraHeaders });
      res.end("temporary failure");
      return;
    }

    if (file.noLength) {
      log(pathname, req, 200);
      res.writeHead(200, baseHeaders);
      res.end(file.data);
      return;
    }

    if (!file.noRange && file.fakeRange && rangeHeader && rangeHeader !== "bytes=0-0") {
      log(pathname, req, 200);
      res.writeHead(200, { ...baseHeaders, "Content-Length": String(file.size) });
      res.end(file.data);
      return;
    }

    if (!file.noRange && rangeHeader) {
      if (file.size === 0) {
        log(pathname, req, 416);
        res.writeHead(416, { ...baseHeaders, "Content-Range": "bytes */0" });
        res.end();
        return;
      }
      const range = parseRangeHeader(rangeHeader, file.size);
      if (!range) {
        log(pathname, req, 416);
        res.writeHead(416, { ...baseHeaders, "Content-Range": `bytes */${file.size}` });
        res.end();
        return;
      }
      log(pathname, req, 206);
      const headers = {
        ...baseHeaders,
        "Content-Range": `bytes ${range.start}-${range.end}/${file.size}`,
        "Content-Length": String(range.end - range.start + 1)
      };
      res.writeHead(206, headers);
      if (file.throttleMs > 0) streamThrottled(req, res, file, range.start, range.end);
      else res.end(file.data.subarray(range.start, range.end + 1));
      return;
    }

    log(pathname, req, 200);
    res.writeHead(200, { ...baseHeaders, "Content-Length": String(file.size) });
    if (file.throttleMs > 0) streamThrottled(req, res, file, 0, file.size - 1);
    else res.end(file.data);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        base: `http://127.0.0.1:${port}`,
        files,
        requests,
        chunked,
        linkTarget
      });
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Extension helpers                                                          */
/* -------------------------------------------------------------------------- */

async function writeProfilePreferences(userDataDir, downloadDir) {
  const defaultDir = path.join(userDataDir, "Default");
  await mkdir(defaultDir, { recursive: true });
  const preferences = {
    download: {
      default_directory: downloadDir,
      prompt_for_download: false,
      directory_upgrade: true
    },
    savefile: { default_directory: downloadDir },
    browser: { has_seen_welcome_page: true, check_default_browser: false },
    profile: { default_content_setting_values: { automatic_downloads: 1 } }
  };
  await writeFile(path.join(defaultDir, "Preferences"), JSON.stringify(preferences, null, 2));
}

async function launchBrowser({ executablePath, userDataDir }) {
  return puppeteer.launch({
    executablePath,
    headless: !process.env.HEADFUL,
    userDataDir,
    defaultViewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-component-update",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-popup-blocking",
      "--disable-features=Translate,OptimizationHints,MediaRouter,DisableLoadExtensionCommandLineSwitch",
      "--window-size=1280,900"
    ]
  });
}

async function connectExtension(browser) {
  const target = await browser.waitForTarget(
    (candidate) => candidate.type() === "service_worker" && candidate.url().endsWith("/background.js"),
    { timeout: 20000 }
  );
  if (process.env.E2E_DEBUG) {
    const worker = await target.worker();
    worker?.on("console", (message) => console.log(`[sw:${message.type()}] ${message.text()}`));
  }
  const extensionId = new URL(target.url()).host;
  return { extensionId, workerTarget: target };
}

async function openDashboard(browser, extensionId) {
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`, { waitUntil: "domcontentloaded" });
  return page;
}

async function sendRaw(page, message) {
  return page.evaluate(async (msg) => {
    try {
      const response = await chrome.runtime.sendMessage(msg);
      return response ?? { ok: false, error: "No response from the background worker." };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }, message);
}

async function api(page, message) {
  const response = await sendRaw(page, message);
  if (response.ok === false) throw new Error(`${message.type} failed: ${response.error}`);
  return response;
}

async function getState(page) {
  const response = await api(page, { type: "GET_STATE" });
  return response.state;
}

function findRecord(state, id) {
  const record = state.downloads.find((item) => item.id === id);
  if (!record) throw new Error(`Download ${id} disappeared from state.`);
  return record;
}

async function waitFor(page, predicate, { timeout = 30000, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastState = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      lastState = await getState(page);
      const result = predicate(lastState);
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  const summary = lastState
    ? lastState.downloads
        .map((d) => `${d.filename}:${d.status}:${Math.round((d.progress || 0) * 100)}%${d.error ? ` (${d.error})` : ""}`)
        .join("; ")
    : String(lastError);
  throw new Error(`Timed out waiting for ${label}. State: ${summary}`);
}

async function waitForDownload(page, id, statuses, options = {}) {
  const list = Array.isArray(statuses) ? statuses : [statuses];
  const record = await waitFor(
    page,
    (state) => {
      const item = findRecord(state, id);
      if (list.includes(item.status)) return item;
      if (item.status === "failed") throw new Error(`Download "${item.filename}" failed: ${item.error} [${item.failureCode}]`);
      if (item.status === "cancelled") throw new Error(`Download "${item.filename}" was cancelled unexpectedly.`);
      return null;
    },
    { timeout: options.timeout ?? 45000, label: options.label || `${id} -> ${list.join("/")}` }
  );
  return record;
}

async function enqueue(page, items) {
  const response = await api(page, {
    type: "ENQUEUE_DOWNLOAD",
    items: Array.isArray(items) ? items : [items]
  });
  return { downloads: response.downloads, state: response.state };
}

async function verifySavedFile(download, expectedData, downloadDir) {
  assert.ok(download.savedPath, `savedPath missing for ${download.filename}`);
  let filePath = download.savedPath;
  if (!path.isAbsolute(filePath)) filePath = path.join(downloadDir, filePath);
  assert.ok(
    filePath.startsWith(downloadDir + path.sep),
    `Expected file inside ${downloadDir}, got ${filePath}`
  );
  let info = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      info = await stat(filePath);
      break;
    } catch {
      await sleep(100);
    }
  }
  assert.ok(info, `Saved file not found: ${filePath}`);
  assert.equal(info.size, expectedData.length, `size of ${path.basename(filePath)}`);
  const data = await readFile(filePath);
  assert.ok(data.equals(expectedData), `content of ${path.basename(filePath)} matches server data`);
  return filePath;
}

/* -------------------------------------------------------------------------- */
/* Main test                                                                  */
/* -------------------------------------------------------------------------- */

async function main() {
  const chromePath = findChrome();
  console.log(`Chrome for Testing: ${chromePath}`);

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const outputRoot = path.join(ROOT, "test-output", "e2e", runId);
  const downloadDir = path.join(outputRoot, "downloads");
  const userDataDir = path.join(outputRoot, "profile");
  await mkdir(downloadDir, { recursive: true });
  await mkdir(userDataDir, { recursive: true });
  await writeProfilePreferences(userDataDir, downloadDir);

  const serverInfo = await startServer();
  const { base, files, requests, chunked, linkTarget } = serverInfo;
  let browser = null;
  let page = null;
  let failed = false;

  const updateSettings = async (patch) => {
    const response = await api(page, { type: "UPDATE_SETTINGS", patch });
    return response.settings;
  };

  try {
    console.log(`Server: ${base}`);
    console.log(`Profile: ${userDataDir}`);
    console.log(`Downloads: ${downloadDir}`);

    browser = await launchBrowser({ executablePath: chromePath, userDataDir });
    const { extensionId } = await connectExtension(browser);
    console.log(`Extension ID: ${extensionId}`);
    page = await openDashboard(browser, extensionId);

    // Wait for the service worker and dashboard UI to initialize.
    await waitFor(page, (state) => Array.isArray(state.downloads), { timeout: 15000, label: "engine init" });

    await updateSettings({
      subdirectory: "e2e-dl",
      categorize: false,
      notifications: false,
      maxConcurrentDownloads: 3,
      connectionsPerDownload: 4,
      maxChunkSizeMb: 1,
      chunkThresholdMb: 1,
      maxRetries: 5,
      retryBaseDelayMs: 200,
      retryMaxDelayMs: 1000,
      connectionTimeoutMs: 5000,
      conflictAction: "uniquify",
      filenameTemplate: "{filename}",
      autoResumeOnStartup: true
    });

    /* ---------------------------------------------------------------- */
    console.log("1. Chunked Range download with expected SHA-256...");
    const chunkedSha = sha256Hex(chunked.data);
    {
      const { downloads } = await enqueue(page, {
        url: `${base}/files/chunked.bin`,
        filename: "chunked.bin",
        expectedSha256: chunkedSha,
        source: "e2e"
      });
      const id = downloads[0].id;
      const record = await waitForDownload(page, id, "completed");
      assert.equal(record.supportsRange, true);
      assert.ok(record.totalChunks >= 4, `expected multiple chunks, got ${record.totalChunks}`);
      assert.equal(record.totalSize, chunked.size);
      assert.equal(record.sha256, chunkedSha);
      assert.equal(record.integrity, "verified");
      assert.equal(record.progress, 1);
      await verifySavedFile(record, chunked.data, downloadDir);

      const ranged = requests.filter(
        (entry) => entry.path === "/files/chunked.bin" && entry.range && entry.range !== "bytes=0-0"
      );
      assert.ok(ranged.length >= record.totalChunks, `expected >= ${record.totalChunks} ranged requests, saw ${ranged.length}`);
      assert.ok(ranged.some((entry) => !entry.range.startsWith("bytes=0-")), "resumed/fetched a non-zero chunk offset");
      console.log(`   ok: ${record.totalChunks} segments, ${ranged.length} ranged requests`);
    }

    /* ---------------------------------------------------------------- */
    console.log("2. Server that lies about Range support falls back to one stream...");
    {
      const file = files.get("/files/fakerange.bin");
      const before = requests.length;
      const { downloads } = await enqueue(page, { url: `${base}/files/fakerange.bin`, filename: "fakerange.bin" });
      const id = downloads[0].id;
      const record = await waitForDownload(page, id, "completed");
      assert.equal(record.supportsRange, false);
      assert.equal(record.totalChunks, 1);
      assert.equal(record.totalSize, file.size);
      assert.equal(record.sha256, sha256Hex(file.data));
      assert.equal(record.integrity, "computed");
      await verifySavedFile(record, file.data, downloadDir);
      const newRequests = requests.slice(before).filter((entry) => entry.path === "/files/fakerange.bin");
      assert.ok(
        newRequests.some((entry) => entry.range && entry.range !== "bytes=0-0"),
        "engine attempted a ranged chunk request before falling back"
      );
      console.log(`   ok: fallback streamed ${file.size} bytes`);
    }

    /* ---------------------------------------------------------------- */
    console.log("3. No-Range stream, unknown-length stream, empty file and server-advertised digest...");
    {
      const beforeRequests = requests.length;
      const items = [
        { url: `${base}/files/norange.bin`, filename: "norange.bin" },
        { url: `${base}/files/unknown.bin`, filename: "unknown.bin" },
        { url: `${base}/files/empty.bin`, filename: "empty.bin" },
        { url: `${base}/files/digest.bin`, filename: "digest.bin" }
      ];
      const { downloads } = await enqueue(page, items);
      const records = [];
      for (const download of downloads) {
        records.push(await waitForDownload(page, download.id, "completed"));
      }
      const byName = Object.fromEntries(records.map((record) => [record.filename, record]));
      const newRequests = requests.slice(beforeRequests);
      assert.equal(
        newRequests.filter((entry) => entry.path === "/files/norange.bin").length,
        1,
        "no-Range downloads reuse the probe response instead of fetching twice"
      );
      assert.equal(
        newRequests.filter((entry) => entry.path === "/files/unknown.bin").length,
        1,
        "unknown-length downloads reuse the probe response instead of fetching twice"
      );

      const norange = byName["norange.bin"];
      const norangeFile = files.get("/files/norange.bin");
      assert.equal(norange.supportsRange, false);
      assert.equal(norange.totalChunks, 1);
      assert.equal(norange.totalSize, norangeFile.size);
      assert.equal(norange.sha256, sha256Hex(norangeFile.data));
      await verifySavedFile(norange, norangeFile.data, downloadDir);

      const unknown = byName["unknown.bin"];
      const unknownFile = files.get("/files/unknown.bin");
      assert.equal(unknown.totalSize, unknownFile.size);
      assert.equal(unknown.supportsRange, false);
      assert.equal(unknown.sha256, sha256Hex(unknownFile.data));
      await verifySavedFile(unknown, unknownFile.data, downloadDir);

      const empty = byName["empty.bin"];
      assert.equal(empty.totalSize, 0);
      assert.equal(empty.totalChunks, 0);
      assert.equal(empty.sha256, sha256Hex(Buffer.alloc(0)));
      await verifySavedFile(empty, Buffer.alloc(0), downloadDir);

      const digest = byName["digest.bin"];
      const digestFile = files.get("/files/digest.bin");
      assert.equal(digest.integrity, "verified");
      assert.equal(digest.sha256, sha256Hex(digestFile.data));
      assert.equal(digest.serverSha256, sha256Hex(digestFile.data));
      await verifySavedFile(digest, digestFile.data, downloadDir);
      console.log("   ok: 4 files saved and verified");
    }

    /* ---------------------------------------------------------------- */
    console.log("4. Automatic retry of failed segments with backoff...");
    {
      const file = files.get("/files/flaky.bin");
      const { downloads } = await enqueue(page, { url: `${base}/files/flaky.bin`, filename: "flaky.bin" });
      const record = await waitForDownload(page, downloads[0].id, "completed");
      assert.ok(record.retriesTotal >= 2, `expected retries, saw ${record.retriesTotal}`);
      assert.equal(record.sha256, sha256Hex(file.data));
      await verifySavedFile(record, file.data, downloadDir);
      const failures = requests.filter((entry) => entry.path === "/files/flaky.bin" && entry.status === 503);
      assert.ok(failures.length >= 2, `expected 503 responses, saw ${failures.length}`);
      console.log(`   ok: recovered after ${record.retriesTotal} retries`);
    }

    /* ---------------------------------------------------------------- */
    console.log("5. SHA-256 mismatch fails the download and keeps server-advertised bad digests failing...");
    {
      const file = files.get("/files/mismatch.bin");
      const wrong = "0".repeat(64);
      const { downloads } = await enqueue(page, {
        url: `${base}/files/mismatch.bin`,
        filename: "mismatch.bin",
        expectedSha256: wrong
      });
      const record = await waitForDownload(page, downloads[0].id, "failed");
      assert.equal(record.failureCode, "CHECKSUM_MISMATCH");
      assert.equal(record.integrity, "mismatch");
      assert.equal(record.sha256, sha256Hex(file.data));
      assert.match(record.error, /SHA-256/i);

      const badFile = files.get("/files/baddigest.bin");
      const second = await enqueue(page, { url: `${base}/files/baddigest.bin`, filename: "baddigest.bin" });
      const bad = await waitForDownload(page, second.downloads[0].id, "failed");
      assert.equal(bad.failureCode, "CHECKSUM_MISMATCH");
      assert.equal(bad.integrity, "mismatch");
      assert.equal(bad.sha256, sha256Hex(badFile.data));
      assert.equal(existsSync(path.join(downloadDir, "e2e-dl", "mismatch.bin")), false, "mismatched file must not be saved");
    }

    /* ---------------------------------------------------------------- */
    console.log("6. Duplicate filenames are uniquified...");
    {
      const file = files.get("/files/dup.bin");
      const { downloads } = await enqueue(page, [
        { url: `${base}/files/dup.bin`, filename: "dupe.bin" },
        { url: `${base}/files/dup.bin`, filename: "dupe.bin" }
      ]);
      const records = [];
      for (const download of downloads) records.push(await waitForDownload(page, download.id, "completed"));
      const names = records.map((record) => path.basename(record.savedPath)).sort();
      assert.deepEqual(names, ["dupe(1).bin", "dupe.bin"]);
      for (const record of records) await verifySavedFile(record, file.data, downloadDir);
      console.log(`   ok: saved as ${names.join(" and ")}`);
    }

    /* ---------------------------------------------------------------- */
    console.log("7. Pause and resume a multi-connection download...");
    {
      await updateSettings({ connectionsPerDownload: 2, maxChunkSizeMb: 1, chunkThresholdMb: 1 });
      const file = files.get("/files/slow.bin");
      const beforeRequests = requests.length;
      const { downloads } = await enqueue(page, { url: `${base}/files/slow.bin`, filename: "slow.bin" });
      const id = downloads[0].id;

      await waitFor(
        page,
        (state) => {
          const item = findRecord(state, id);
          return item.status === "downloading" && item.downloadedBytes >= 96 * 1024;
        },
        { timeout: 15000, label: "partial slow download" }
      );

      const pausedResponse = await api(page, { type: "PAUSE_DOWNLOAD", id });
      assert.equal(pausedResponse.download.status, "paused");
      const paused = findRecord(pausedResponse.state, id);
      assert.equal(paused.status, "paused");
      assert.ok(paused.downloadedBytes > 0, "some bytes were persisted before pause");
      assert.ok(paused.downloadedBytes < paused.totalSize, "download paused before completion");
      const bytesAtPause = paused.downloadedBytes;

      await sleep(700);
      const afterWait = findRecord(await getState(page), id);
      assert.equal(afterWait.status, "paused");
      assert.equal(afterWait.downloadedBytes, bytesAtPause, "no progress while paused");

      const resumed = await api(page, { type: "RESUME_DOWNLOAD", id });
      assert.ok(["queued", "downloading"].includes(resumed.download.status));
      const record = await waitForDownload(page, id, "completed", { timeout: 30000 });
      assert.equal(record.sha256, sha256Hex(file.data));
      await verifySavedFile(record, file.data, downloadDir);

      const slowRequests = requests
        .slice(beforeRequests)
        .filter((entry) => entry.path === "/files/slow.bin" && entry.range);
      const resumedRange = slowRequests.find((entry) => {
        const match = /^bytes=(\d+)-/.exec(entry.range);
        return match && Number(match[1]) > 0;
      });
      assert.ok(resumedRange, "resume requested the remaining bytes from a non-zero offset");
      console.log(`   ok: paused at ${bytesAtPause} bytes, resumed from offset ${resumedRange.range}`);
    }

    /* ---------------------------------------------------------------- */
    console.log("8. Resume after browser restart...");
    {
      const file = files.get("/files/restart.bin");
      const { downloads } = await enqueue(page, { url: `${base}/files/restart.bin`, filename: "restart.bin" });
      const restartId = downloads[0].id;
      await waitFor(
        page,
        (state) => {
          const item = findRecord(state, restartId);
          return item.status === "downloading" && item.downloadedBytes >= 128 * 1024;
        },
        { timeout: 15000, label: "partial restart download" }
      );
      const partial = findRecord(await getState(page), restartId);
      assert.ok(partial.downloadedBytes < partial.totalSize);
      console.log(`   closing browser at ${partial.downloadedBytes} bytes...`);
      await browser.close();
      browser = null;
      page = null;
      await sleep(300);

      browser = await launchBrowser({ executablePath: chromePath, userDataDir });
      const connected = await connectExtension(browser);
      page = await openDashboard(browser, connected.extensionId);
      const persisted = await waitFor(
        page,
        (state) => {
          const item = state.downloads.find((entry) => entry.id === restartId);
          if (!item) return null;
          if (["queued", "downloading", "saving", "merging", "paused"].includes(item.status)) return item;
          return null;
        },
        { timeout: 15000, label: "persisted record after restart" }
      );
      assert.ok(
        ["queued", "downloading", "saving", "merging", "paused"].includes(persisted.status),
        `unexpected status after restart: ${persisted.status}`
      );
      const record = await waitForDownload(page, restartId, "completed", { timeout: 60000 });
      assert.equal(record.sha256, sha256Hex(file.data));
      assert.equal(record.integrity, "computed");
      await verifySavedFile(record, file.data, downloadDir);

      const settingsAfter = (await api(page, { type: "GET_STATE" })).state.settings;
      assert.equal(settingsAfter.subdirectory, "e2e-dl", "settings survive restart");
      console.log("   ok: download resumed after restart and finished");
    }

    /* ---------------------------------------------------------------- */
    console.log("9. Page link detection and click capture (content script)...");
    {
      const page2 = await browser.newPage();
      await page2.goto(`${base}/page.html`, { waitUntil: "load" });
      await sleep(400);

      const pageInfo = await api(page, { type: "GET_PAGE_LINKS" });
      const resources = pageInfo.page.resources || [];
      const target = resources.find((resource) => resource.url.endsWith("/files/link-target.zip"));
      assert.ok(target, `expected link-target.zip in page scan, got: ${JSON.stringify(resources)}`);
      assert.equal(target.source, "link");
      assert.equal(target.ext, "zip");
      assert.ok(pageInfo.page.pageUrl.endsWith("/page.html"));

      await page2.bringToFront();
      await page2.click("#dl-link");
      await sleep(300);
      assert.equal(new URL(page2.url()).pathname, "/page.html", "click interception prevented navigation");

      const captured = await waitFor(
        page,
        (state) =>
          state.downloads.find(
            (item) => item.source === "page-link" && item.url.endsWith("/files/link-target.zip")
          ) || null,
        { timeout: 15000, label: "captured link download" }
      );
      const activeTabUrl = await page.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        return tab?.url || "";
      });
      assert.ok(
        activeTabUrl.endsWith("/dashboard.html"),
        `clicking a download link should open and focus the download window, got ${activeTabUrl}`
      );
      const record = await waitForDownload(page, captured.id, "completed");
      assert.equal(record.sha256, sha256Hex(linkTarget.data));
      await verifySavedFile(record, linkTarget.data, downloadDir);
      // Keep the page tab open so the dashboard can still inspect the active page in the UI test.
      console.log(`   ok: scan found ${resources.length} file link(s), click captured and saved the file`);
    }

    /* ---------------------------------------------------------------- */
    console.log("10. Dashboard UI: history, filters, search, sort and settings...");
    {
      await page.bringToFront();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".download-card", { timeout: 10000 });
      const totalCards = await page.$$eval(".download-card", (nodes) => nodes.length);
      assert.ok(totalCards >= 10, `expected history cards, saw ${totalCards}`);

      // Captured page detection panel should render for the active page tab.
      await page.waitForSelector("#detected-card:not([hidden]) .detected-item", { timeout: 8000 });
      const detectedText = await page.$eval("#detected-list", (node) => node.textContent);
      assert.match(detectedText, /link-target\.zip/);

      // Search filter.
      await page.$eval("#search-input", (input) => {
        input.value = "chunked";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await sleep(120);
      let visible = await page.$$eval(".download-card .file-name", (nodes) => nodes.map((n) => n.textContent));
      assert.deepEqual(visible, ["chunked.bin"]);

      await page.$eval("#search-input", (input) => {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await sleep(120);

      // Failed filter.
      await page.click('#filter-chips [data-filter="failed"]');
      await sleep(120);
      const failedStatuses = await page.$$eval(".download-card", (nodes) => nodes.map((n) => n.dataset.status));
      assert.ok(failedStatuses.length >= 2, `expected failed records, saw ${failedStatuses.length}`);
      assert.ok(failedStatuses.every((status) => status === "failed"));
      await page.click('#filter-chips [data-filter="all"]');
      await sleep(120);

      // Sort by filename and verify with the template used in tests.
      await page.select("#sort-select", "name-asc");
      await sleep(120);
      const sorted = await page.$$eval(".download-card .file-name", (nodes) => nodes.map((n) => n.textContent));
      assert.deepEqual(sorted, [...sorted].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })));

      // Card actions and status pills are rendered.
      const statusPills = await page.$$eval(".status-pill", (nodes) => nodes.map((n) => n.textContent));
      assert.ok(statusPills.some((text) => /Completed/i.test(text)));
      assert.ok(statusPills.some((text) => /Failed/i.test(text)));
      const completedCard = await page.$('.download-card[data-status="completed"]');
      assert.ok(completedCard, "completed card present");
      const actionLabels = await page.$$eval('.download-card[data-status="completed"] .action-btn', (nodes) =>
        nodes.map((n) => n.textContent.trim())
      );
      assert.ok(actionLabels.some((label) => label.includes("Open")));
      assert.ok(actionLabels.some((label) => label.includes("Show in folder")));
      assert.ok(actionLabels.some((label) => label.includes("Remove")));

      // Settings view.
      await page.click("#nav-settings");
      await page.waitForSelector("#view-settings:not([hidden])", { timeout: 5000 });
      const concurrency = await page.$eval('[data-setting="maxConcurrentDownloads"]', (input) => input.value);
      assert.equal(concurrency, "3");
      const subdirectory = await page.$eval('[data-setting="subdirectory"]', (input) => input.value);
      assert.equal(subdirectory, "e2e-dl");
      const preview = await page.$eval("#template-preview", (node) => node.textContent);
      assert.equal(preview, "quarterly-report.pdf");
      const customFolderHint = await page.$eval("#custom-dir-name", (node) => node.textContent);
      assert.match(customFolderHint, /No folder selected/);
      console.log(`   ok: ${totalCards} history cards rendered, filters/search/sort/settings work`);
    }

    /* ---------------------------------------------------------------- */
    console.log("11. Cancel a running download, retry it, and use a cross-origin referrer...");
    {
      const file = files.get("/files/restart.bin");
      const { downloads } = await enqueue(page, {
        url: `${base}/files/restart.bin`,
        filename: "cancel-retry.bin",
        referrer: `http://localhost:${serverInfo.port}/page.html`,
        source: "e2e"
      });
      const id = downloads[0].id;
      await waitFor(
        page,
        (state) => {
          const item = findRecord(state, id);
          return item.status === "downloading" && item.downloadedBytes >= 64 * 1024;
        },
        { timeout: 15000, label: "partial download before cancel" }
      );
      const cancelled = await api(page, { type: "CANCEL_DOWNLOAD", id });
      assert.equal(cancelled.download.status, "cancelled");
      assert.equal(cancelled.download.chunks.length, 0);
      assert.equal(existsSync(path.join(downloadDir, "e2e-dl", "cancel-retry.bin")), false);
      await waitFor(
        page,
        (state) => findRecord(state, id).status === "cancelled",
        { timeout: 5000, label: "cancelled state" }
      );

      // Retrying a cancelled download starts it over from the server.
      await api(page, { type: "RETRY_DOWNLOAD", id });
      const record = await waitForDownload(page, id, "completed", { timeout: 45000 });
      assert.equal(record.sha256, sha256Hex(file.data));
      assert.equal(record.integrity, "computed");
      await verifySavedFile(record, file.data, downloadDir);
      console.log("   ok: cancelled, retried from scratch and saved with cross-origin referrer");
    }

    /* ---------------------------------------------------------------- */
    console.log("12. Exhausted retries fail the download; a manual retry succeeds...");
    {
      const file = files.get("/files/bounce.bin");
      await updateSettings({ maxRetries: 0, retryBaseDelayMs: 100, retryMaxDelayMs: 400 });
      const { downloads } = await enqueue(page, { url: `${base}/files/bounce.bin`, filename: "bounce.bin" });
      const id = downloads[0].id;
      const failed = await waitForDownload(page, id, "failed", { timeout: 20000 });
      assert.equal(failed.failureCode, "CHUNK_RETRIES_EXHAUSTED");
      assert.ok(failed.chunks.length > 0, "failed download keeps its segment plan for retry");
      assert.equal(existsSync(path.join(downloadDir, "e2e-dl", "bounce.bin")), false);

      await updateSettings({ maxRetries: 5, retryBaseDelayMs: 200, retryMaxDelayMs: 1000 });
      await api(page, { type: "RETRY_DOWNLOAD", id });
      const record = await waitForDownload(page, id, "completed", { timeout: 30000 });
      assert.equal(record.sha256, sha256Hex(file.data));
      await verifySavedFile(record, file.data, downloadDir);
      console.log("   ok: manual retry recovered the failed download");
    }

    /* ---------------------------------------------------------------- */
    console.log("13. Remove a single record and clear finished history...");
    {
      const before = (await getState(page)).downloads;
      const completed = before.find((item) => item.status === "completed");
      assert.ok(completed, "a completed record to remove");
      const removed = await api(page, { type: "REMOVE_DOWNLOAD", id: completed.id });
      assert.equal(removed.state.downloads.some((item) => item.id === completed.id), false);

      const cleared = await api(page, { type: "CLEAR_FINISHED" });
      assert.ok(cleared.removed >= 1, `expected finished records to be cleared, got ${cleared.removed}`);
      assert.equal(
        cleared.state.downloads.length,
        0,
        `expected no records left after clearing finished history, got ${cleared.state.downloads.length}`
      );
      console.log(`   ok: removed one card and cleared ${cleared.removed} finished record(s)`);
    }

    /* ---------------------------------------------------------------- */
    console.log("14. Desktop notifications fire for completed downloads...");
    {
      const before = await page.evaluate(() => chrome.notifications.getAll());

      await updateSettings({ notifications: false });
      const disabledTest = await sendRaw(page, { type: "TEST_NOTIFICATION" });
      assert.equal(disabledTest.ok, false);
      assert.match(disabledTest.error, /turned off/i);

      await updateSettings({ notifications: true });
      const testNotification = await api(page, { type: "TEST_NOTIFICATION" });
      assert.equal(testNotification.ok, true);
      assert.ok(testNotification.notificationId, "test notification id returned");

      const file = files.get("/files/digest.bin");
      const { downloads } = await enqueue(page, { url: `${base}/files/digest.bin`, filename: "notify.bin" });
      const id = downloads[0].id;
      const record = await waitForDownload(page, id, "completed", { timeout: 30000 });
      await verifySavedFile(record, file.data, downloadDir);
      await sleep(400);

      const after = await page.evaluate(() => chrome.notifications.getAll());
      const created = Object.keys(after).filter((key) => !(key in before));
      assert.ok(
        created.some((key) => key.startsWith("fd-download-")),
        `expected a completion notification, got ${JSON.stringify(created)}`
      );
      const status = await api(page, { type: "GET_NOTIFICATION_STATUS" });
      assert.equal(status.status.ok, true);
      assert.equal(status.status.kind, "download");
      assert.match(status.status.title, /Download complete/i);
      assert.equal(status.status.sound, "played", `notification sound should play: ${status.status.soundError || ""}`);
      console.log(`   ok: created test notification and completion notification (${created.length} new)`);
      await updateSettings({ notifications: false });
    }

    console.log("\nAll E2E checks passed.");
  } catch (error) {
    failed = true;
    console.error("\nE2E failed:", error);
    if (error?.stack) console.error(error.stack);
    process.exitCode = 1;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Ignore browser shutdown errors.
      }
    }
    await new Promise((resolve) => serverInfo.server.close(() => resolve()));
    if (!failed && !process.env.KEEP_E2E_OUTPUT) {
      await rm(outputRoot, { recursive: true, force: true }).catch(() => {});
    } else {
      console.error(`E2E artifacts kept in ${outputRoot}`);
    }
  }
}

await main();
