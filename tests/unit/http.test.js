import test from "node:test";
import assert from "node:assert/strict";
import {
  base64ToHex,
  bytesToHex,
  computeBackoffDelay,
  errorMessageForStatus,
  expectedSha256FromHeaders,
  isRetryableHttpStatus,
  normalizeSha256,
  parseContentLength,
  parseContentRange
} from "../../src/http.js";

const HEX = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const BASE64 = "n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=";

test("parseContentRange parses valid ranges", () => {
  assert.deepEqual(parseContentRange("bytes 0-499/1234"), { start: 0, end: 499, total: 1234 });
  assert.deepEqual(parseContentRange("bytes 500-1233/*"), { start: 500, end: 1233, total: null });
  assert.deepEqual(parseContentRange("bytes */1234"), { start: null, end: null, total: 1234 });
  assert.deepEqual(parseContentRange("bytes */*"), { start: null, end: null, total: null });
});

test("parseContentRange rejects malformed or impossible ranges", () => {
  assert.equal(parseContentRange(""), null);
  assert.equal(parseContentRange("bytes 10-5/20"), null);
  assert.equal(parseContentRange("bytes 0-20/20"), null);
  assert.equal(parseContentRange("items 0-5/10"), null);
  assert.equal(parseContentRange("bytes 0-5"), null);
  assert.equal(parseContentRange("bytes -1-5/10"), null);
});

test("parseContentLength", () => {
  assert.equal(parseContentLength("0"), 0);
  assert.equal(parseContentLength("1234"), 1234);
  assert.equal(parseContentLength(""), null);
  assert.equal(parseContentLength(null), null);
  assert.equal(parseContentLength("-1"), null);
  assert.equal(parseContentLength("abc"), null);
});

test("retryable HTTP statuses", () => {
  for (const status of [408, 425, 429, 500, 502, 503, 504]) assert.equal(isRetryableHttpStatus(status), true);
  for (const status of [400, 401, 403, 404, 416, 501, 505]) assert.equal(isRetryableHttpStatus(status), false);
});

test("computeBackoffDelay grows exponentially and respects bounds", () => {
  const delays = [0, 1, 2, 3, 4].map((attempt) => computeBackoffDelay(attempt, 1000, 30000, () => 0.5));
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000]);
  assert.equal(computeBackoffDelay(10, 1000, 30000, () => 1), 30000);
  assert.equal(computeBackoffDelay(10, 1000, 30000, () => 0), 24000);
  assert.equal(computeBackoffDelay(-5, 1000, 30000, () => 0.5), 1000);
  assert.equal(computeBackoffDelay(2, 0, 30000, () => 0.5), 0);
});

test("normalizeSha256 accepts common prefixes and rejects invalid values", () => {
  assert.equal(normalizeSha256(HEX), HEX);
  assert.equal(normalizeSha256(HEX.toUpperCase()), HEX);
  assert.equal(normalizeSha256(`sha256:${HEX}`), HEX);
  assert.equal(normalizeSha256(`SHA-256=${HEX}`), HEX);
  assert.equal(normalizeSha256(`  ${HEX.slice(0, 32)} ${HEX.slice(32)}  `), HEX);
  assert.equal(normalizeSha256("abc"), null);
  assert.equal(normalizeSha256(""), null);
  assert.equal(normalizeSha256(null), null);
  assert.equal(normalizeSha256(123), null);
});

test("base64ToHex and bytesToHex", () => {
  assert.equal(base64ToHex(BASE64), HEX);
  assert.equal(base64ToHex("not base64!"), null);
  assert.equal(base64ToHex("YWJj"), null);
  assert.equal(bytesToHex(new Uint8Array([0, 15, 255])), "000fff");
});

test("expectedSha256FromHeaders understands common digest headers", () => {
  assert.equal(expectedSha256FromHeaders({ "x-checksum-sha256": HEX }), HEX);
  assert.equal(expectedSha256FromHeaders({ "x-amz-checksum-sha256": BASE64 }), HEX);
  assert.equal(expectedSha256FromHeaders({ digest: `sha-256=${BASE64}` }), HEX);
  assert.equal(expectedSha256FromHeaders({ "repr-digest": `sha-256=:${BASE64}:` }), HEX);
  assert.equal(expectedSha256FromHeaders({ "content-digest": `sha-256=:${BASE64}:, sha-512=:abc:` }), HEX);
  assert.equal(expectedSha256FromHeaders({ "content-type": "application/zip" }), null);
  assert.equal(expectedSha256FromHeaders(null), null);
});

test("errorMessageForStatus", () => {
  assert.match(errorMessageForStatus(404), /not found/i);
  assert.match(errorMessageForStatus(403), /access denied/i);
  assert.match(errorMessageForStatus(429), /rate-limiting/i);
  assert.match(errorMessageForStatus(503), /server error/i);
  assert.match(errorMessageForStatus(418, "I'm a teapot"), /418/);
});
