import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDownloadUrl } from "../../src/format.js";

test("normalizeDownloadUrl converts GitHub blob URLs to raw file URLs", () => {
  assert.equal(
    normalizeDownloadUrl(
      "https://github.com/GunterMueller/Books-3/blob/master/Design%20Patterns%20Elements%20of%20Reusable%20Object-Oriented%20Software.pdf"
    ),
    "https://raw.githubusercontent.com/GunterMueller/Books-3/master/Design%20Patterns%20Elements%20of%20Reusable%20Object-Oriented%20Software.pdf"
  );
  assert.equal(
    normalizeDownloadUrl("https://www.github.com/owner/repo/blob/feature/test/docs/file.zip?raw=true#top"),
    "https://raw.githubusercontent.com/owner/repo/feature/test/docs/file.zip"
  );
});

test("normalizeDownloadUrl leaves other URLs unchanged", () => {
  assert.equal(
    normalizeDownloadUrl("https://github.com/owner/repo/raw/master/file.pdf"),
    "https://github.com/owner/repo/raw/master/file.pdf"
  );
  assert.equal(
    normalizeDownloadUrl("https://raw.githubusercontent.com/owner/repo/master/file.pdf"),
    "https://raw.githubusercontent.com/owner/repo/master/file.pdf"
  );
  assert.equal(
    normalizeDownloadUrl("https://example.com/owner/repo/blob/master/file.pdf"),
    "https://example.com/owner/repo/blob/master/file.pdf"
  );
  assert.equal(normalizeDownloadUrl("not a url"), null);
  assert.equal(normalizeDownloadUrl("ftp://github.com/owner/repo/blob/master/file.pdf"), null);
});
