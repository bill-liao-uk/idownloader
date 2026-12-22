import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSavePath,
  categoryForFilename,
  dateTokens,
  filenameFromUrl,
  inferExtensionFromMime,
  inferMimeFromFilename,
  numberedFilename,
  parseContentDisposition,
  renderFilename,
  resolveFilename,
  sanitizeFilename,
  sanitizeFolderSegment,
  splitFilenameExtension
} from "../../src/filename.js";
import { DEFAULT_SETTINGS } from "../../src/constants.js";

test("sanitizeFilename strips paths and unsafe characters", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("folder\\file?.zip"), "file_.zip");
  assert.equal(sanitizeFilename("  hello   world.txt  "), "hello world.txt");
  assert.equal(sanitizeFilename("CON"), "_CON");
  assert.equal(sanitizeFilename("..."), "download");
  assert.equal(sanitizeFilename(""), "download");
});

test("sanitizeFilename preserves the extension when shortening long names", () => {
  const name = `${"a".repeat(400)}.tar.gz`;
  const sanitized = sanitizeFilename(name);
  assert.ok(sanitized.length <= 180);
  assert.ok(sanitized.endsWith(".gz"));
});

test("sanitizeFolderSegment removes path traversal", () => {
  assert.equal(sanitizeFolderSegment(".."), "");
  assert.equal(sanitizeFolderSegment("...hidden"), "hidden");
  assert.equal(sanitizeFolderSegment("a:b"), "a_b");
  assert.equal(sanitizeFolderSegment("a/b"), "b");
});

test("parseContentDisposition handles quoted, plain and RFC 5987 forms", () => {
  assert.equal(parseContentDisposition('attachment; filename="report final.pdf"'), "report final.pdf");
  assert.equal(parseContentDisposition("attachment; filename=report.pdf"), "report.pdf");
  assert.equal(
    parseContentDisposition("attachment; filename=fallback.txt; filename*=UTF-8''na%C3%AFve%20file.txt"),
    "naïve file.txt"
  );
  assert.equal(
    parseContentDisposition("attachment; filename*=iso-8859-1''caf%E9.txt"),
    "café.txt"
  );
  assert.equal(parseContentDisposition("attachment"), null);
  assert.equal(parseContentDisposition(null), null);
});

test("filenameFromUrl decodes the last path segment", () => {
  assert.equal(filenameFromUrl("https://example.com/a/b/file%20name.zip?x=1"), "file name.zip");
  assert.equal(filenameFromUrl("https://example.com/"), null);
  assert.equal(filenameFromUrl("not a url"), null);
});

test("MIME/extension helpers", () => {
  assert.equal(inferExtensionFromMime("application/pdf; charset=binary"), "pdf");
  assert.equal(inferExtensionFromMime("application/x-unknown"), "");
  assert.equal(inferMimeFromFilename("movie.MKV"), "video/x-matroska");
  assert.equal(inferMimeFromFilename("unknown.xyz"), "application/octet-stream");
});

test("resolveFilename prefers explicit name, then disposition, then URL, then MIME", () => {
  assert.equal(
    resolveFilename({
      preferredName: "chosen.bin",
      disposition: 'attachment; filename="server.zip"',
      finalUrl: "https://example.com/url.tar",
      mimeType: "application/zip"
    }),
    "chosen.bin"
  );
  assert.equal(
    resolveFilename({
      disposition: 'attachment; filename="server.zip"',
      finalUrl: "https://example.com/url.tar",
      mimeType: "application/zip"
    }),
    "server.zip"
  );
  assert.equal(
    resolveFilename({
      disposition: "",
      finalUrl: "https://example.com/url.tar",
      mimeType: "application/zip"
    }),
    "url.tar"
  );
  assert.equal(
    resolveFilename({
      disposition: "",
      finalUrl: "https://example.com/download",
      mimeType: "application/pdf"
    }),
    "download.pdf"
  );
  assert.equal(
    resolveFilename({
      disposition: "",
      finalUrl: "https://example.com/download",
      mimeType: "application/octet-stream"
    }),
    "download.bin"
  );
});

test("resolveFilename keeps the original filename and extension", () => {
  const pdfUrl =
    "https://raw.githubusercontent.com/GunterMueller/Books-3/master/Design%20Patterns%20Elements%20of%20Reusable%20Object-Oriented%20Software.pdf";
  assert.equal(
    resolveFilename({
      disposition: "",
      finalUrl: pdfUrl,
      url: "https://github.com/GunterMueller/Books-3/blob/master/Design%20Patterns%20Elements%20of%20Reusable%20Object-Oriented%20Software.pdf",
      mimeType: "application/octet-stream"
    }),
    "Design Patterns Elements of Reusable Object-Oriented Software.pdf"
  );
  assert.equal(
    resolveFilename({
      preferredName: "manual-name",
      disposition: "",
      finalUrl: pdfUrl,
      mimeType: "application/octet-stream"
    }),
    "manual-name.pdf"
  );
  assert.equal(
    resolveFilename({
      disposition: 'attachment; filename="report"',
      finalUrl: "https://example.com/files/report.pdf",
      mimeType: "application/octet-stream"
    }),
    "report.pdf"
  );
});

test("numberedFilename appends the counter before the extension", () => {
  assert.deepEqual(splitFilenameExtension("archive.tar.gz"), { stem: "archive.tar", ext: ".gz" });
  assert.equal(numberedFilename("file.pdf", 1), "file(1).pdf");
  assert.equal(numberedFilename("file.pdf", 12), "file(12).pdf");
  assert.equal(numberedFilename("README", 2), "README(2)");
  assert.equal(numberedFilename(".hidden", 1), "hidden(1)");
});

test("renderFilename replaces tokens and preserves extensions", () => {
  const date = new Date(2024, 0, 2, 3, 4, 5);
  assert.deepEqual(dateTokens(date), { date: "2024-01-02", time: "03-04-05" });
  assert.equal(renderFilename("{filename}", { filename: "archive.zip", date }), "archive.zip");
  assert.equal(renderFilename("{name}-{date}.{ext}", { filename: "archive.zip", date }), "archive-2024-01-02.zip");
  assert.equal(renderFilename("{host}-{filename}", { filename: "a.txt", host: "example.com", date }), "example.com-a.txt");
  assert.equal(renderFilename("download-{date}", { filename: "a.zip", date }), "download-2024-01-02.zip");
  assert.equal(renderFilename("{unknown}", { filename: "a.zip", date }), "{unknown}.zip");
  assert.equal(renderFilename("", { filename: "a.zip", date }), "a.zip");
});

test("categoryForFilename maps extensions", () => {
  assert.equal(categoryForFilename("video.mp4"), "Videos");
  assert.equal(categoryForFilename("song.flac"), "Audio");
  assert.equal(categoryForFilename("photo.JPG"), "Images");
  assert.equal(categoryForFilename("paper.pdf"), "Documents");
  assert.equal(categoryForFilename("bundle.tar.gz"), "Archives");
  assert.equal(categoryForFilename("setup.dmg"), "Software");
  assert.equal(categoryForFilename("unknown.xyz"), "Other");
});

test("buildSavePath applies subdirectory, template and category", () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    subdirectory: "Downloads/Nested",
    categorize: true,
    filenameTemplate: "{filename}"
  };
  const result = buildSavePath({
    filename: "clip.mp4",
    settings,
    url: "https://example.com/clip.mp4",
    date: new Date(2024, 0, 2)
  });
  assert.equal(result.filename, "clip.mp4");
  assert.equal(result.folder, "Downloads/Nested/Videos");
  assert.equal(result.relativePath, "Downloads/Nested/Videos/clip.mp4");

  const flat = buildSavePath({
    filename: "unknown.xyz",
    settings: { ...settings, subdirectory: "", categorize: true },
    url: "https://example.com/unknown.xyz",
    date: new Date()
  });
  assert.equal(flat.folder, "");
  assert.equal(flat.relativePath, "unknown.xyz");
});
