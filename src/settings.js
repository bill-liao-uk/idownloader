import { CONFLICT_ACTIONS, DEFAULT_SETTINGS, SETTING_LIMITS } from "./constants.js";
import { clamp } from "./format.js";

export const SETTINGS_SCHEMA_VERSION = 2;

function toInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number) : fallback;
}

/**
 * Migrate settings persisted by v1, which defaulted to a nested
 * "File Downloader/<Category>" destination. Untouched v1 defaults now save
 * directly into the Downloads folder so completed files are immediately visible.
 */
export function migrateStoredSettings(raw, schemaVersion) {
  if (!raw || typeof raw !== "object") return raw;
  const storedVersion = Number.isFinite(Number(schemaVersion)) ? Number(schemaVersion) : 1;
  if (storedVersion >= SETTINGS_SCHEMA_VERSION) return raw;
  const next = { ...raw };
  if (next.subdirectory === "File Downloader" && next.categorize === true) {
    next.subdirectory = "";
    next.categorize = false;
  }
  return next;
}

export function normalizeSettings(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const settings = { ...DEFAULT_SETTINGS, ...input };

  for (const [key, limits] of Object.entries(SETTING_LIMITS)) {
    settings[key] = clamp(toInteger(settings[key], DEFAULT_SETTINGS[key]), limits.min, limits.max);
  }
  if (settings.retryMaxDelayMs < settings.retryBaseDelayMs) {
    settings.retryMaxDelayMs = settings.retryBaseDelayMs;
  }

  settings.notifications = Boolean(settings.notifications);
  settings.categorize = Boolean(settings.categorize);
  settings.useCustomDirectory = Boolean(settings.useCustomDirectory);
  settings.autoResumeOnStartup = Boolean(settings.autoResumeOnStartup);

  settings.subdirectory = String(settings.subdirectory ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .slice(0, 200);
  settings.customDirectoryName = String(settings.customDirectoryName ?? "").slice(0, 200);
  if (!settings.customDirectoryName) settings.useCustomDirectory = false;

  const template = String(settings.filenameTemplate ?? "").trim().slice(0, 120);
  settings.filenameTemplate = template || DEFAULT_SETTINGS.filenameTemplate;

  if (!CONFLICT_ACTIONS.includes(settings.conflictAction)) {
    settings.conflictAction = DEFAULT_SETTINGS.conflictAction;
  }
  return settings;
}
