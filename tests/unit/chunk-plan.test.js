import test from "node:test";
import assert from "node:assert/strict";
import { chunkLength, isChunkComplete, planChunks } from "../../src/chunk-plan.js";
import { MIN_CHUNK_SIZE } from "../../src/constants.js";

const MB = 1024 * 1024;

function assertCoverage(chunks, size) {
  assert.ok(chunks.length > 0);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks.at(-1).end, size - 1);
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    assert.equal(chunk.index, index);
    if (index > 0) assert.equal(chunk.start, chunks[index - 1].end + 1);
    assert.ok(chunk.end >= chunk.start);
    assert.equal(chunkLength(chunk, size), chunk.end - chunk.start + 1);
  }
  assert.equal(
    chunks.reduce((sum, chunk) => sum + chunkLength(chunk, size), 0),
    size
  );
}

test("empty files produce no segments", () => {
  assert.deepEqual(planChunks({ size: 0, supportsRange: true, connections: 4 }), []);
  assert.deepEqual(planChunks({ size: 0, supportsRange: false, connections: 4 }), []);
});

test("small or unknown files use a single streaming segment", () => {
  const small = planChunks({ size: 1024, supportsRange: true, connections: 4, chunkThreshold: 2 * MB });
  assert.equal(small.length, 1);
  assert.equal(small[0].start, 0);
  assert.equal(small[0].end, 1023);
  assert.equal(chunkLength(small[0], 1024), 1024);

  const unknown = planChunks({ size: null, supportsRange: false, connections: 4 });
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].end, null);
  assert.equal(chunkLength(unknown[0], null), null);

  const noRange = planChunks({ size: 50 * MB, supportsRange: false, connections: 4 });
  assert.equal(noRange.length, 1);
  assert.equal(noRange[0].end, 50 * MB - 1);
});

test("large ranged files are split into contiguous segments", () => {
  const size = 100 * MB;
  const chunks = planChunks({
    size,
    supportsRange: true,
    connections: 4,
    maxChunkSize: 8 * MB,
    chunkThreshold: 2 * MB
  });
  assert.ok(chunks.length >= 8);
  assertCoverage(chunks, size);
  for (const chunk of chunks) {
    assert.ok(chunkLength(chunk, size) <= 8 * MB);
  }
});

test("segment count stays bounded for enormous files", () => {
  const size = 200 * 1024 * MB;
  const chunks = planChunks({
    size,
    supportsRange: true,
    connections: 8,
    maxChunkSize: 8 * MB,
    chunkThreshold: 2 * MB
  });
  assert.ok(chunks.length <= 512);
  assertCoverage(chunks, size);
});

test("connections=1 keeps a single segment", () => {
  const chunks = planChunks({ size: 64 * MB, supportsRange: true, connections: 1, maxChunkSize: 8 * MB });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].end, 64 * MB - 1);
});

test("chunk size never drops below the minimum for small ranged files", () => {
  const chunks = planChunks({
    size: 3 * MB,
    supportsRange: true,
    connections: 8,
    maxChunkSize: 8 * MB,
    chunkThreshold: 1 * MB
  });
  assert.ok(chunks.length >= 2);
  assertCoverage(chunks, 3 * MB);
  for (const chunk of chunks) assert.ok(chunkLength(chunk, 3 * MB) >= MIN_CHUNK_SIZE || chunks.length === 1);
});

test("isChunkComplete understands known, unknown and empty lengths", () => {
  assert.equal(isChunkComplete(null), true);
  assert.equal(isChunkComplete({ status: "completed" }), true);
  assert.equal(isChunkComplete({ status: "pending", received: 10 }, null), false);
  assert.equal(isChunkComplete({ start: 0, end: 9, received: 10 }, 10), true);
  assert.equal(isChunkComplete({ start: 0, end: 9, received: 9 }, 10), false);
  assert.equal(isChunkComplete({ start: 0, end: null, received: 999 }, null), false);
});
