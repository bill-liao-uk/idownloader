import * as db from "./src/db.js";
import { numberedFilename } from "./src/filename.js";

const OPEN_URL_LIFETIME_MS = 5 * 60 * 1000;

async function buildBlob(downloadId, mimeType, totalSize) {
  const records = await db.getChunks(downloadId);
  const total = records.reduce((sum, record) => sum + (record.blob?.size || 0), 0);
  if (Number.isFinite(totalSize) && totalSize >= 0 && total !== totalSize) {
    throw new Error(`Segment data is incomplete (${total} of ${totalSize} bytes).`);
  }
  return new Blob(records.map((record) => record.blob), {
    type: mimeType || "application/octet-stream"
  });
}

async function resolveDirectory(rootHandle, folder) {
  let directory = rootHandle;
  const segments = String(folder || "")
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);
  for (const segment of segments) {
    directory = await directory.getDirectoryHandle(segment, { create: true });
  }
  return directory;
}

async function fileExists(directory, name) {
  try {
    await directory.getFileHandle(name, { create: false });
    return true;
  } catch (error) {
    if (error?.name === "NotFoundError") return false;
    // A directory or an unusable name also counts as a collision.
    return error?.name === "TypeMismatchError";
  }
}

async function uniqueFilename(directory, filename) {
  if (!(await fileExists(directory, filename))) return filename;
  for (let index = 1; index < 500; index += 1) {
    const candidate = numberedFilename(filename, index);
    if (!(await fileExists(directory, candidate))) return candidate;
  }
  return numberedFilename(filename, Date.now());
}

async function getReadWritePermission(handle) {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission(options)) === "granted") return true;
  try {
    return (await handle.requestPermission(options)) === "granted";
  } catch {
    return false;
  }
}

async function saveToCustomDirectory(message) {
  const stored = await db.getHandle("customDirectory");
  if (!stored?.handle) {
    return { ok: false, code: "NO_CUSTOM_DIR", error: "No custom download folder is configured." };
  }
  if (!(await getReadWritePermission(stored.handle))) {
    return {
      ok: false,
      code: "PERMISSION_DENIED",
      error: "Permission to the custom download folder was not granted."
    };
  }

  const directory = await resolveDirectory(stored.handle, message.folder);
  const filename =
    message.conflictAction === "overwrite"
      ? message.filename
      : await uniqueFilename(directory, message.filename);
  const blob = await buildBlob(message.downloadId, message.mimeType, message.totalSize);
  const fileHandle = await directory.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      // Ignore abort errors.
    }
    throw error;
  }
  // Remember the exact folder handle so the file can be opened from history later.
  await db.setHandle(`custom:${message.downloadId}`, { handle: directory });

  const folder = String(message.folder || "");
  return {
    ok: true,
    mode: "custom",
    filename,
    folder,
    relativePath: folder ? `${folder}/${filename}` : filename,
    size: blob.size
  };
}

async function assembleForBrowser(message) {
  const blob = await buildBlob(message.downloadId, message.mimeType, message.totalSize);
  const objectUrl = URL.createObjectURL(blob);
  return {
    ok: true,
    mode: "downloads",
    objectUrl,
    filename: message.filename,
    relativePath: message.relativePath,
    size: blob.size
  };
}

async function openCustomFile(message) {
  const stored = await db.getHandle(`custom:${message.downloadId}`);
  if (!stored?.handle) {
    return { ok: false, error: "The original folder for this file is no longer available." };
  }
  if (!(await getReadWritePermission(stored.handle))) {
    return { ok: false, error: "Permission to the custom folder was not granted. Re-authorize it in Settings." };
  }
  const fileHandle = await stored.handle.getFileHandle(message.filename, { create: false });
  const file = await fileHandle.getFile();
  const objectUrl = URL.createObjectURL(file);
  setTimeout(() => URL.revokeObjectURL(objectUrl), OPEN_URL_LIFETIME_MS);
  return { ok: true, objectUrl };
}

let notificationAudio = null;

async function playNotificationSound() {
  try {
    if (!notificationAudio) {
      notificationAudio = new Audio(chrome.runtime.getURL("sounds/notification.wav"));
      notificationAudio.preload = "auto";
      notificationAudio.volume = 0.85;
    }
    try {
      notificationAudio.pause();
      notificationAudio.currentTime = 0;
    } catch {
      // Ignore rewind errors on a not-yet-loaded element.
    }
    await notificationAudio.play();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

async function handleMessage(message) {
  switch (message.type) {
    case "PING":
      return { ok: true };
    case "ASSEMBLE_AND_SAVE":
      return message.mode === "custom" ? saveToCustomDirectory(message) : assembleForBrowser(message);
    case "REVOKE_URL":
      if (message.url) URL.revokeObjectURL(message.url);
      return { ok: true };
    case "OPEN_CUSTOM_FILE":
      return openCustomFile(message);
    case "PLAY_NOTIFICATION_SOUND":
      return playNotificationSound();
    default:
      return { ok: false, error: `Unknown offscreen request: ${message.type}` };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "offscreen") return false;
  handleMessage(message)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({ ok: false, error: error?.message || String(error) });
    });
  return true;
});
