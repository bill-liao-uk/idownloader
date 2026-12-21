# Chrome File Downloader

A build-free Manifest V3 Chrome extension that downloads files with parallel HTTP Range requests, pause/resume, automatic retries, SHA-256 verification, and a full download manager window.

## Features

- **Multi-connection downloads** — files above a configurable threshold are split into contiguous byte ranges and fetched by several workers at once. Each segment is persisted to IndexedDB as it arrives, so completed work survives pauses and browser restarts.
- **Pause, resume, cancel, retry** — range-aware downloads resume from the last persisted byte. Streams without Range support restart cleanly from byte 0.
- **Automatic retries** — failed requests and stalls are retried with exponential backoff. Retry counts and delays are configurable.
- **Browser-restart recovery** — in-progress and saving downloads are reconciled on startup. Optional auto-resume, plus a watchdog alarm that repairs stale states.
- **SHA-256 verification** — a streaming pure-JS SHA-256 implementation hashes every file. Verification checks an explicitly supplied hash first, then any valid `sha-256` digest advertised by the server (`Repr-Digest`, `Digest`, `Content-Digest`, `x-checksum-sha256`, `x-amz-checksum-sha256`). Mismatches fail the download and never save the file.
- **Capture without hijacking native downloads** — content-script click interception, page scanning (links, media, embeds), right-click context menus, and manual URL entry. Chrome's own downloads are not intercepted.
- **Full manager window** — progress bars, live speed/ETA, segment maps, filters, search, sorting, error and integrity status, copyable SHA-256 hashes, detected-page-files panel, and settings.
- **Flexible destinations** — Chrome's Downloads folder with an optional subdirectory and automatic category folders, or a user-chosen folder via the File System Access API where supported.
- **Filename handling** — `Content-Disposition` (including RFC 5987), redirect-aware names, template tokens, sanitization, and duplicate naming (`uniquify` or `overwrite`).
- **History** — up to 1000 records, finished filters, open file, show in folder, remove, and clear finished.

## Installation (unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder (the folder containing `manifest.json`).
4. Pin **Chrome File Downloader** to the toolbar if desired.

There is no build step; all files are loaded as-is. Chrome 123 or newer is required.

## Usage

- Click the toolbar icon or open the extension's options page to open the manager window. The toolbar action has no popup.
- **Start a download** from the manager by pasting an HTTP(S) URL, optionally setting a filename and expected SHA-256, and choosing **Start download**.
- **Capture from pages**:
  - Click a download link on a page; the content script intercepts it and queues it in the manager.
  - Open the manager on a page and use the **Files on this page** panel to select and queue detected links/media.
  - Use the right-click menu on a link, image, video, audio element, or page.
- **Manage downloads**: pause/resume/cancel active items, retry failed or cancelled ones, open completed files, show them in the folder (Chrome Downloads destination only), remove items, and clear finished history.

### Settings

| Setting | Default | Notes |
| --- | --- | --- |
| Max concurrent downloads | `3` | 1–10; running, merging and saving downloads occupy a slot |
| Connections per download | `4` | 1–8; `1` keeps a single segment |
| Max segment size | `8` MB | 1–64 MB |
| Range threshold | `2` MB | Files smaller than this use one ranged/streaming segment |
| Max retries | `5` | 0–10 per request |
| Retry base delay | `1000` ms | 200–10000 ms, exponential growth |
| Retry max delay | `30000` ms | 1000–120000 ms |
| Connection timeout | `30000` ms | 5–120 seconds |
| Notifications | on | Completion and failure notifications |
| Subdirectory | `File Downloader` | Relative to Chrome's Downloads folder, or inside the custom folder |
| Categorize by type | on | Adds `Videos`, `Audio`, `Images`, `Documents`, `Archives`, `Software` folders |
| Filename template | `{filename}` | Tokens: `{filename}`, `{name}`, `{ext}`, `{date}`, `{time}`, `{host}` |
| Duplicate handling | `uniquify` | `uniquify`, `overwrite`, or `prompt` |
| Custom folder | off | Uses the File System Access API where available, with permission prompts |
| Auto-resume on startup | on | Queued/running downloads resume after the browser restarts |

## How downloads work

1. A probe request (`Range: bytes=0-0`) discovers the final URL, size, MIME type, filename, `Accept-Ranges` behavior, ETag and server hashes.
2. Range-capable files are split into contiguous segments, sized so a few segments are queued per connection. If a ranged request unexpectedly returns `200`, the engine switches to a single stream and restarts cleanly.
3. Workers fetch segments with `Range` requests, validate `206` status, `Content-Range`, total size and ETag, and flush data to IndexedDB every 1 MB or 750 ms.
4. When all segments finish, the service worker hashes the persisted data, verifies integrity, and asks the offscreen document to assemble a `Blob`.
   - For Chrome's Downloads destination, the offscreen document returns an object URL, the service worker calls `chrome.downloads.download`, and waits for completion.
   - For a custom folder, the offscreen document writes the blob directly through the chosen directory handle.
5. History and settings live in `chrome.storage.local`; segment blobs and folder handles live in IndexedDB database `file-downloader-db` (stores `chunks` and `handles`).

## Permissions

- `downloads`, `downloads.open` — save assembled files through Chrome and open completed files.
- `storage`, `unlimitedStorage` — persist settings, history and segment data.
- `alarms` — watchdog alarm for stale or interrupted operations.
- `notifications` — completion and failure alerts.
- `contextMenus` — right-click capture commands.
- `offscreen` — assemble `Blob`s and write to custom directories.
- `tabs` — find the active page for link scanning and locate the manager window.
- `<all_urls>` host permission — fetch download URLs from the service worker and scan pages.

## Limitations and notes

- Chrome extensions cannot reveal files in arbitrary folders, so **Show in folder** is disabled for custom-folder downloads; **Open** works while the folder permission remains granted.
- Custom folder support depends on the File System Access API and user-granted directory permissions. If the folder becomes unavailable, the file is saved to Chrome's Downloads folder with a note.
- Resuming mid-file requires server `Range` support and stable content (ETag/length). Servers without Range support, unknown-length responses, and compressed responses fall back to a single stream that restarts on interruption.
- Progress for streams that do not return a `Content-Length` is shown as bytes downloaded rather than a percentage.
- The extension intentionally does not intercept Chrome's native downloads; capture occurs through page click interception, page scans, context menus and manual URL entry.
- `chrome.downloads` filenames are relative paths under the user's Downloads directory. Absolute paths and parent-directory references are rejected/sanitized.

## Project structure

```
manifest.json          Manifest V3 definition
background.js          Service worker: window management, capture, menus, messaging, notifications
offscreen.html/.js     Blob assembly, chrome.downloads hand-off support, custom-folder writes
content.js             Click interception and page link/media scanning
dashboard.html/.css/.js Download manager UI
src/
  constants.js         Defaults, statuses, categories, MIME maps, limits
  engine.js            Queueing, probing, segment workers, retries, hashing, saving, history
  chunk-plan.js        Segment planning and completion checks
  sha256.js            Incremental pure-JS SHA-256
  http.js              Range/digest header parsing, retry classification, backoff
  filename.js          Filename resolution, templates, sanitization, save paths
  format.js            Formatting and URL helpers
  db.js                IndexedDB helpers (`chunks`, `handles`)
  settings.js          Settings normalization
  offscreen-client.js  Offscreen document lifecycle and messaging
scripts/generate-icons.mjs  Reproducible PNG icon generator
tests/                 Unit tests and end-to-end tests
```

## Testing

Unit tests cover SHA-256 correctness against Node's crypto, segment planning, filename/header parsing, settings normalization and formatting helpers:

```bash
npm install
npm run test:unit
```

The end-to-end suite launches Chrome for Testing with the unpacked extension and a local Node HTTP server. It verifies chunked Range downloads, Range-lie fallback, no-Range/unknown-length/empty files, digest verification, retries and backoff, checksum mismatches, duplicate naming, pause/resume, browser-restart recovery, page scanning/click capture, dashboard UI filters/search/sort/settings, cancellation and manual retry, and history removal:

```bash
npx @puppeteer/browsers install chrome@stable --path .cache
npm run test:e2e
```

Set `HEADFUL=1` to watch the browser, `E2E_DEBUG=1` for service-worker console output, or `KEEP_E2E_OUTPUT=1` to keep the temporary profile and downloads. Run `npm run icons` to regenerate the PNG icons.
