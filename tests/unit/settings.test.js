import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, SETTING_LIMITS } from "../../src/constants.js";
import { migrateStoredSettings, normalizeSettings, SETTINGS_SCHEMA_VERSION } from "../../src/settings.js";
import { clamp, extensionOf, formatBytes, formatDuration, formatSpeed, hostFromUrl, safeHttpUrl } from "../../src/format.js";

test("normalizeSettings applies defaults and clamps numeric limits", () => {
  const settings = normalizeSettings({});
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    assert.deepEqual(settings[key], value, key);
  }

  const clamped = normalizeSettings({
    maxConcurrentDownloads: 99,
    connectionsPerDownload: 0,
    maxChunkSizeMb: -5,
    chunkThresholdMb: 500,
    maxRetries: 50,
    retryBaseDelayMs: 1,
    retryMaxDelayMs: 1,
    connectionTimeoutMs: 999999
  });
  assert.equal(clamped.maxConcurrentDownloads, SETTING_LIMITS.maxConcurrentDownloads.max);
  assert.equal(clamped.connectionsPerDownload, SETTING_LIMITS.connectionsPerDownload.min);
  assert.equal(clamped.maxChunkSizeMb, SETTING_LIMITS.maxChunkSizeMb.min);
  assert.equal(clamped.chunkThresholdMb, SETTING_LIMITS.chunkThresholdMb.max);
  assert.equal(clamped.maxRetries, SETTING_LIMITS.maxRetries.max);
  assert.equal(clamped.retryBaseDelayMs, SETTING_LIMITS.retryBaseDelayMs.min);
  assert.equal(clamped.retryMaxDelayMs, SETTING_LIMITS.retryMaxDelayMs.min);
  assert.equal(clamped.connectionTimeoutMs, SETTING_LIMITS.connectionTimeoutMs.max);
});

test("normalizeSettings normalizes booleans, text and conflict actions", () => {
  const settings = normalizeSettings({
    notifications: 0,
    categorize: "yes",
    autoResumeOnStartup: 0,
    useCustomDirectory: 1,
    customDirectoryName: "  My Folder  ",
    subdirectory: "/nested/path/",
    filenameTemplate: "   ",
    conflictAction: "explode"
  });
  assert.equal(settings.notifications, false);
  assert.equal(settings.categorize, true);
  assert.equal(settings.autoResumeOnStartup, false);
  assert.equal(settings.useCustomDirectory, true);
  assert.equal(settings.customDirectoryName, "  My Folder  ");
  assert.equal(settings.subdirectory, "nested/path");
  assert.equal(settings.filenameTemplate, "{filename}");
  assert.equal(settings.conflictAction, "uniquify");
});

test("custom destination requires a folder name", () => {
  const settings = normalizeSettings({ useCustomDirectory: true, customDirectoryName: "" });
  assert.equal(settings.useCustomDirectory, false);
});

test("defaults save directly into the Downloads folder", () => {
  assert.equal(DEFAULT_SETTINGS.subdirectory, "");
  assert.equal(DEFAULT_SETTINGS.categorize, false);
});

test("v1 default destination settings migrate to the Downloads root", () => {
  const migrated = migrateStoredSettings(
    { subdirectory: "File Downloader", categorize: true, notifications: false },
    undefined
  );
  assert.equal(migrated.subdirectory, "");
  assert.equal(migrated.categorize, false);
  assert.equal(migrated.notifications, false);

  const custom = migrateStoredSettings(
    { subdirectory: "My Files", categorize: true },
    1
  );
  assert.equal(custom.subdirectory, "My Files");
  assert.equal(custom.categorize, true);

  const current = migrateStoredSettings(
    { subdirectory: "File Downloader", categorize: true },
    SETTINGS_SCHEMA_VERSION
  );
  assert.equal(current.subdirectory, "File Downloader");
  assert.equal(current.categorize, true);
});

test("format helpers", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1.0 KB");
  assert.equal(formatBytes(1024 * 1024 * 5.5), "5.5 MB");
  assert.equal(formatBytes(-1), "—");
  assert.equal(formatBytes(null), "—");
  assert.equal(formatSpeed(0), "—");
  assert.equal(formatSpeed(1536), "1.5 KB/s");
  assert.equal(formatDuration(0), "< 1s");
  assert.equal(formatDuration(59), "59s");
  assert.equal(formatDuration(60), "1m");
  assert.equal(formatDuration(125), "2m 5s");
  assert.equal(formatDuration(3660), "1h 1m");
  assert.equal(formatDuration(90000), "1d 1h");
  assert.equal(formatDuration(null), "—");
  assert.equal(clamp(5, 1, 3), 3);
  assert.equal(clamp(-5, 1, 3), 1);
});

test("URL helpers", () => {
  assert.equal(hostFromUrl("https://www.example.com/a"), "example.com");
  assert.equal(hostFromUrl("nope"), "");
  assert.equal(extensionOf("a/b/c.TAR.GZ"), "gz");
  assert.equal(extensionOf("no-extension"), "");
  assert.equal(safeHttpUrl("https://example.com/file.zip"), "https://example.com/file.zip");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("file:///etc/passwd"), null);
  assert.equal(safeHttpUrl("https://example.com/a b"), "https://example.com/a%20b");
  assert.equal(safeHttpUrl("/relative", "https://example.com/dir/"), "https://example.com/relative");
});
