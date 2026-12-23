export const APP_NAME = "File Downloader";
export const DB_NAME = "file-downloader-db";
export const DB_VERSION = 1;
export const OFFSCREEN_PATH = "offscreen.html";
export const WATCHDOG_ALARM = "fd-watchdog";

export const DEFAULT_SETTINGS = Object.freeze({
  maxConcurrentDownloads: 3,
  connectionsPerDownload: 4,
  maxChunkSizeMb: 8,
  chunkThresholdMb: 2,
  maxRetries: 5,
  retryBaseDelayMs: 1000,
  retryMaxDelayMs: 30000,
  connectionTimeoutMs: 30000,
  notifications: true,
  subdirectory: "File Downloader",
  categorize: true,
  filenameTemplate: "{filename}",
  conflictAction: "uniquify",
  useCustomDirectory: false,
  customDirectoryName: "",
  autoResumeOnStartup: true
});

export const SETTING_LIMITS = Object.freeze({
  maxConcurrentDownloads: { min: 1, max: 10 },
  connectionsPerDownload: { min: 1, max: 8 },
  maxChunkSizeMb: { min: 1, max: 64 },
  chunkThresholdMb: { min: 1, max: 100 },
  maxRetries: { min: 0, max: 10 },
  retryBaseDelayMs: { min: 200, max: 10000 },
  retryMaxDelayMs: { min: 1000, max: 120000 },
  connectionTimeoutMs: { min: 5000, max: 120000 }
});

export const CONFLICT_ACTIONS = Object.freeze(["uniquify", "overwrite", "prompt"]);

export const MIN_CHUNK_SIZE = 256 * 1024;
export const STREAM_FLUSH_BYTES = 2 * 1024 * 1024;
export const STREAM_FLUSH_INTERVAL_MS = 750;
export const MAX_HISTORY_RECORDS = 1000;

export const STATUS = Object.freeze({
  QUEUED: "queued",
  DOWNLOADING: "downloading",
  PAUSED: "paused",
  MERGING: "merging",
  SAVING: "saving",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled"
});

/** Statuses that occupy a concurrency slot. */
export const RUNNING_STATUSES = new Set([STATUS.DOWNLOADING, STATUS.MERGING, STATUS.SAVING]);
/** Statuses shown as in-progress in the UI. */
export const ACTIVE_STATUSES = new Set([
  STATUS.QUEUED,
  STATUS.DOWNLOADING,
  STATUS.PAUSED,
  STATUS.MERGING,
  STATUS.SAVING
]);
export const FINISHED_STATUSES = new Set([STATUS.COMPLETED, STATUS.FAILED, STATUS.CANCELLED]);

export const STATUS_LABELS = Object.freeze({
  queued: "Queued",
  downloading: "Downloading",
  paused: "Paused",
  merging: "Processing",
  saving: "Saving",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled"
});

export const CATEGORIES = Object.freeze({
  Videos: ["mp4", "m4v", "mkv", "mov", "avi", "webm", "flv", "wmv", "mpeg", "mpg", "3gp", "ts"],
  Audio: ["mp3", "m4a", "wav", "flac", "ogg", "opus", "aac", "wma", "aiff"],
  Images: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "tiff", "tif", "heic", "avif", "svg", "psd"],
  Documents: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "txt", "rtf", "csv", "md", "epub", "mobi"],
  Archives: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "cab"],
  Software: ["exe", "msi", "dmg", "pkg", "deb", "rpm", "apk", "appimage", "crx", "jar", "bat", "cmd", "sh"]
});

export const EXTENSION_MIME_TYPES = Object.freeze({
  pdf: "application/pdf",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  tar: "application/x-tar",
  gz: "application/gzip",
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  flac: "audio/flac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  epub: "application/epub+zip",
  exe: "application/vnd.microsoft.portable-executable",
  msi: "application/x-msi",
  dmg: "application/x-apple-diskimage",
  apk: "application/vnd.android.package-archive",
  iso: "application/x-iso9660-image"
});

export const MIME_EXTENSIONS = Object.freeze({
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/vnd.rar": "rar",
  "application/x-rar-compressed": "rar",
  "application/x-7z-compressed": "7z",
  "application/x-tar": "tar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
  "application/json": "json",
  "application/xml": "xml",
  "text/xml": "xml",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/html": "html",
  "application/epub+zip": "epub",
  "application/x-iso9660-image": "iso",
  "application/vnd.android.package-archive": "apk",
  "application/x-msdownload": "exe",
  "application/x-msi": "msi",
  "application/x-apple-diskimage": "dmg",
  "application/vnd.microsoft.portable-executable": "exe",
  "application/x-java-archive": "jar",
  "application/octet-stream": "bin",
  "video/mp4": "mp4",
  "video/x-matroska": "mkv",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/ogg": "ogg",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg"
});

export const EXECUTABLE_EXTENSIONS = new Set([
  "exe", "msi", "dmg", "pkg", "apk", "appimage", "bat", "cmd", "com", "scr", "ps1", "vbs", "jar", "crx", "deb", "rpm", "sh"
]);

/** Extensions that the content script intercepts / lists as files. */
export const DOWNLOAD_EXTENSIONS = [
  "pdf", "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "img",
  "mp4", "m4v", "mkv", "mov", "avi", "webm", "flv", "wmv", "mp3", "m4a", "wav", "flac", "ogg", "opus", "aac",
  "apk", "exe", "msi", "dmg", "pkg", "deb", "rpm", "appimage", "crx", "jar", "bin", "wasm",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "csv", "tsv", "txt", "rtf", "md",
  "epub", "mobi", "json", "xml", "yaml", "yml", "sql", "db", "sqlite", "torrent", "psd", "ai", "sketch", "fig"
];
