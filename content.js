(() => {
  "use strict";

  const DOWNLOAD_EXTENSIONS = new Set([
    "pdf", "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "img",
    "mp4", "m4v", "mkv", "mov", "avi", "webm", "flv", "wmv", "mp3", "m4a", "wav", "flac", "ogg", "opus", "aac",
    "apk", "exe", "msi", "dmg", "pkg", "deb", "rpm", "appimage", "crx", "jar", "bin", "wasm",
    "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "csv", "tsv", "txt", "rtf", "md",
    "epub", "mobi", "json", "xml", "yaml", "yml", "sql", "db", "sqlite", "torrent", "psd", "ai", "sketch", "fig"
  ]);
  const SUSPICIOUS_EXTENSIONS = new Set([
    "exe", "msi", "dmg", "pkg", "apk", "appimage", "bat", "cmd", "com", "scr", "ps1", "vbs", "jar", "crx", "deb", "rpm", "sh"
  ]);
  const DOWNLOAD_MIME = /^(application\/(pdf|zip|x-rar-compressed|vnd\.rar|vnd\.android\.package-archive|x-msdownload|x-msi|x-apple-diskimage|x-iso9660-image|x-java-archive|epub\+zip|json|xml|x-bittorrent|octet-stream|wasm)|audio\/|video\/|font\/)/i;
  const MAX_RESOURCES = 150;

  let lastSignature = "";
  let scanTimer = null;

  function decodeSegment(value) {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function extensionOfPath(pathname) {
    const base = (pathname || "").split("/").filter(Boolean).pop() || "";
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return "";
    return base.slice(dot + 1).toLowerCase();
  }

  function absoluteHttpUrl(raw) {
    if (!raw || typeof raw !== "string") return null;
    try {
      const url = new URL(raw, location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      return url;
    } catch {
      return null;
    }
  }

  function inspectElement(rawUrl, source, element) {
    const url = absoluteHttpUrl(rawUrl);
    if (!url) return null;
    const filename = (url.pathname.split("/").filter(Boolean).pop() || "");
    const decodedName = decodeSegment(filename);
    const ext = extensionOfPath(url.pathname);
    const downloadAttr = element?.getAttribute?.("download");
    const hasDownloadAttr = element?.hasAttribute?.("download") === true;
    const declaredType =
      element?.getAttribute?.("type") ||
      element?.closest?.("video, audio")?.getAttribute?.("type") ||
      "";
    const mimeType = String(declaredType).split(";")[0].trim().toLowerCase();

    const byExtension = DOWNLOAD_EXTENSIONS.has(ext);
    const byDownloadAttr = hasDownloadAttr;
    const byMime = DOWNLOAD_MIME.test(mimeType);
    if (!byExtension && !byDownloadAttr && !byMime) return null;

    return {
      url: url.href,
      name: decodedName || url.hostname,
      explicitName: Boolean(downloadAttr && downloadAttr.trim()),
      downloadName: downloadAttr && downloadAttr.trim() ? downloadAttr.trim() : null,
      ext,
      mimeType,
      source,
      suspicious: SUSPICIOUS_EXTENSIONS.has(ext)
    };
  }

  function collectLinks() {
    const found = new Map();
    const add = (candidate) => {
      if (!candidate || found.has(candidate.url)) return;
      if (found.size >= MAX_RESOURCES) return;
      found.set(candidate.url, {
        url: candidate.url,
        name: candidate.explicitName ? candidate.downloadName : candidate.name,
        explicitName: candidate.explicitName,
        ext: candidate.ext,
        source: candidate.source,
        suspicious: candidate.suspicious
      });
    };

    for (const element of document.querySelectorAll("a[href], area[href]")) {
      add(inspectElement(element.href, "link", element));
    }
    for (const element of document.querySelectorAll("video[src], video source[src], audio[src], audio source[src]")) {
      add(inspectElement(element.src || element.getAttribute("src"), "media", element));
    }
    for (const element of document.querySelectorAll("embed[src], object[data]")) {
      add(inspectElement(element.src || element.data || element.getAttribute("data"), "media", element));
    }
    return [...found.values()];
  }

  function signatureOf(resources) {
    return `${location.href}|${resources.map((resource) => `${resource.url}|${resource.name}`).join("|")}`;
  }

  function publishLinks(force = false) {
    const resources = collectLinks();
    const signature = signatureOf(resources);
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    try {
      chrome.runtime
        .sendMessage({
          type: "PAGE_LINKS",
          pageUrl: location.href,
          pageTitle: document.title,
          resources
        })
        .catch(() => {});
    } catch {
      // The extension context can be invalidated when the extension is reloaded.
    }
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => publishLinks(false), 500);
  }

  function showToast(message) {
    const host = document.documentElement || document.body;
    if (!host) return;
    const toast = document.createElement("div");
    toast.textContent = `File Downloader: ${message}`;
    toast.style.cssText =
      "position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:380px;padding:12px 16px;" +
      "border-radius:12px;background:#1e1b4b;color:#fff;font:13px/1.45 system-ui,-apple-system,sans-serif;" +
      "box-shadow:0 12px 32px rgba(15,23,42,.35);border:1px solid rgba(255,255,255,.14)";
    host.append(toast);
    setTimeout(() => toast.remove(), 6000);
  }

  function interceptDownloadLink(event) {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target?.closest?.("a[href], area[href]");
    if (!anchor) return;

    let candidate = null;
    try {
      candidate = inspectElement(anchor.href, "link", anchor);
    } catch {
      return;
    }
    if (!candidate) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    try {
      chrome.runtime
        .sendMessage({
          type: "CAPTURE_DOWNLOAD",
          url: candidate.url,
          name: candidate.explicitName ? candidate.downloadName : candidate.name,
          explicitName: candidate.explicitName,
          referrer: location.href
        })
        .then((response) => {
          if (response && response.ok === false) {
            showToast(response.error || "The download could not be started.");
          }
        })
        .catch(() => {
          showToast("The download could not be started. Reload the page and try again.");
        });
    } catch {
      showToast("Reload the page to reconnect the extension.");
    }
  }

  function startObserver() {
    if (!document.documentElement) return;
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "src", "data", "type", "download"]
    });
    publishLinks(true);
  }

  document.addEventListener("click", interceptDownloadLink, true);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SCAN_LINKS") {
      const resources = collectLinks();
      lastSignature = signatureOf(resources);
      sendResponse({
        pageUrl: location.href,
        pageTitle: document.title,
        resources
      });
    }
    return false;
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  } else {
    startObserver();
  }
})();
