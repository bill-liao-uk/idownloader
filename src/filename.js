import {
  CATEGORIES,
  EXTENSION_MIME_TYPES,
  MIME_EXTENSIONS
} from "./constants.js";
import { baseName, extensionOf, hostFromUrl } from "./format.js";

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_FILENAME_LENGTH = 180;

function decodeComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function sanitizeFilename(input, fallback = "download") {
  let name = String(input ?? "").normalize("NFC");
  // Only ever keep the final path component.
  name = baseName(name.replace(/\0/g, ""));
  name = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "");

  if (!name) return fallback;
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;

  if (name.length > MAX_FILENAME_LENGTH) {
    const dot = name.lastIndexOf(".");
    const hasExt = dot > 0 && name.length - dot <= 16;
    const stem = hasExt ? name.slice(0, dot) : name;
    const ext = hasExt ? name.slice(dot) : "";
    name = `${stem.slice(0, MAX_FILENAME_LENGTH - ext.length)}${ext}`.replace(/[\s.]+$/g, "");
  }
  return name || fallback;
}

export function sanitizeFolderSegment(input) {
  const segment = sanitizeFilename(input, "");
  if (!segment || segment === "." || segment === "..") return "";
  return segment.replace(/^\.+/, "").replace(/\.+$/g, "").trim() || "";
}

/**
 * Parse a Content-Disposition header and return the suggested filename.
 * RFC 5987 `filename*=` takes precedence over `filename=`.
 */
export function parseContentDisposition(header) {
  if (!header) return null;
  const value = String(header);

  const extended = value.match(/filename\*\s*=\s*([^;]+)/i);
  if (extended) {
    let raw = extended[1].trim().replace(/^"|"$/g, "");
    const parts = raw.split("'");
    if (parts.length >= 3) {
      const charset = parts[0].toLowerCase() || "utf-8";
      raw = parts.slice(2).join("'");
      if (charset === "iso-8859-1" || charset === "latin1") {
        try {
          const bytes = [];
          raw = raw.replace(/%([0-9a-f]{2})/gi, (_, hex) => {
            bytes.push(parseInt(hex, 16));
            return `\u0000${bytes.length - 1}\u0000`;
          });
          // Restore literal characters around percent escapes.
          const decoder = new TextDecoder("iso-8859-1");
          raw = raw.replace(/\u0000(\d+)\u0000/g, (_, idx) => decoder.decode(new Uint8Array([bytes[Number(idx)]])));
        } catch {
          raw = decodeComponent(raw);
        }
      } else {
        raw = decodeComponent(raw);
      }
    }
    const parsed = raw.replace(/^["']|["']$/g, "").trim();
    if (parsed) return parsed;
  }

  const quoted = value.match(/filename\s*=\s*"((?:\\.|[^"\\])*)"/i);
  if (quoted) {
    return quoted[1].replace(/\\(.)/g, "$1").trim() || null;
  }
  const plain = value.match(/filename\s*=\s*([^;]+)/i);
  if (plain) {
    const parsed = plain[1].trim().replace(/^"|"$/g, "");
    if (parsed) return parsed;
  }
  return null;
}

export function filenameFromUrl(url) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (!segments.length) return null;
    return decodeComponent(segments[segments.length - 1]);
  } catch {
    return null;
  }
}

export function inferExtensionFromMime(mimeType) {
  if (!mimeType) return "";
  const type = String(mimeType).split(";")[0].trim().toLowerCase();
  return MIME_EXTENSIONS[type] || "";
}

export function inferMimeFromFilename(name) {
  return EXTENSION_MIME_TYPES[extensionOf(name)] || "application/octet-stream";
}

export function splitFilenameExtension(filename) {
  const name = String(filename || "");
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1 || name.length - dot > 16) {
    return { stem: name, ext: "" };
  }
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/**
 * Build a duplicate filename in the form "name(1).ext".
 */
export function numberedFilename(filename, index) {
  const safe = sanitizeFilename(filename || "download");
  const { stem, ext } = splitFilenameExtension(safe);
  const suffix = `(${index})`;
  const maxStem = Math.max(1, MAX_FILENAME_LENGTH - suffix.length - ext.length);
  return `${stem.slice(0, maxStem)}${suffix}${ext}`;
}

function extensionFromUrl(url) {
  const name = filenameFromUrl(url);
  if (!name) return "";
  return extensionOf(sanitizeFilename(decodeComponentSafe(name), ""));
}

/**
 * Decide the initial filename from an explicit hint, Content-Disposition,
 * the URL path, and the MIME type. The original extension is always kept.
 */
export function resolveFilename({ preferredName, disposition, finalUrl, mimeType, url }) {
  const fromDisposition = parseContentDisposition(disposition);
  const fromFinalUrl = filenameFromUrl(finalUrl);
  const fromOriginalUrl = filenameFromUrl(url);
  const source = [preferredName, fromDisposition, fromFinalUrl, fromOriginalUrl].find(
    (value) => typeof value === "string" && value.trim()
  );
  let candidate = sanitizeFilename(decodeComponentSafe(source || "download"));
  if (!extensionOf(candidate)) {
    const ext =
      extensionFromUrl(finalUrl) ||
      extensionFromUrl(url) ||
      extensionOf(sanitizeFilename(decodeComponentSafe(fromDisposition || ""), "")) ||
      inferExtensionFromMime(mimeType);
    if (ext) candidate = `${candidate}.${ext}`;
  }
  return candidate;
}

function decodeComponentSafe(value) {
  if (!value || typeof value !== "string") return value;
  if (!/%[0-9a-f]{2}/i.test(value)) return value;
  return decodeComponent(value);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

export function dateTokens(date = new Date()) {
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  };
}

/**
 * Render a filename template. Supported tokens:
 * {filename}, {name}, {ext}, {date}, {time}, {host}
 */
export function renderFilename(template, input) {
  const original = sanitizeFilename(input.filename || "download");
  const ext = extensionOf(original);
  const stem = ext ? original.slice(0, original.length - ext.length - 1) : original;
  const tokens = dateTokens(input.date ? new Date(input.date) : new Date());
  const source = typeof template === "string" && template.trim() ? template.trim() : "{filename}";
  const values = {
    filename: original,
    name: stem,
    ext,
    date: tokens.date,
    time: tokens.time,
    host: input.host || ""
  };
  let rendered = source.replace(/\{(\w+)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match
  );
  // Preserve the extension when a template neither embeds {filename} nor {ext}.
  if (ext && !/\{(filename|ext)\}/i.test(source) && !rendered.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) {
    rendered = `${rendered}.${ext}`;
  }
  return sanitizeFilename(rendered, original);
}

export function categoryForFilename(name) {
  const ext = extensionOf(name);
  for (const [category, extensions] of Object.entries(CATEGORIES)) {
    if (extensions.includes(ext)) return category;
  }
  return "Other";
}

/**
 * Build the relative save path (also used inside a custom directory).
 */
export function buildSavePath({ filename, settings, url, date }) {
  const original = sanitizeFilename(filename || "download");
  const host = hostFromUrl(url);
  const finalName = renderFilename(settings.filenameTemplate, {
    filename: original,
    host,
    date
  });
  const segments = [];
  const rawDirectory = String(settings.subdirectory || "").replace(/\\/g, "/");
  for (const part of rawDirectory.split("/")) {
    const segment = sanitizeFolderSegment(part);
    if (segment) segments.push(segment);
  }
  if (settings.categorize) {
    const category = categoryForFilename(finalName);
    if (category !== "Other") segments.push(category);
  }
  return {
    filename: finalName,
    folder: segments.join("/"),
    relativePath: [...segments, finalName].join("/")
  };
}
