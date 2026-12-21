import { MIN_CHUNK_SIZE } from "./constants.js";
import { clamp } from "./format.js";

export function chunkLength(chunk, totalSize = null) {
  if (!chunk) return 0;
  if (chunk.end !== null && chunk.end !== undefined) return Math.max(0, chunk.end - chunk.start + 1);
  if (totalSize !== null && totalSize !== undefined) return Math.max(0, totalSize - chunk.start);
  return null;
}

/**
 * Split a file into HTTP Range segments.
 *
 * - Unknown size or servers without Range support: one streaming segment.
 * - Files below chunkThreshold: one segment (Range is still used).
 * - Large files: roughly 4 segments per connection (bounded by min/max chunk
 *   size) so connections stay busy even when individual segments are slow.
 */
export function planChunks({
  size,
  supportsRange,
  connections = 1,
  maxChunkSize = 8 * 1024 * 1024,
  chunkThreshold = 2 * 1024 * 1024,
  minChunkSize = MIN_CHUNK_SIZE
}) {
  if (size !== null && size !== undefined) {
    if (!Number.isFinite(size) || size < 0) throw new Error("Invalid file size.");
    if (size === 0) return [];
  }

  if (size === null || size === undefined || !supportsRange || connections <= 1 || size < chunkThreshold) {
    return [
      {
        index: 0,
        start: 0,
        end: size === null || size === undefined ? null : Math.max(0, size - 1),
        received: 0,
        status: "pending"
      }
    ];
  }

  const MAX_SEGMENTS = 512;
  const workers = Math.max(1, Math.floor(connections));
  const targetSegments = Math.max(2, workers * 4);
  const ideal = Math.ceil(size / targetSegments);
  let chunkSize = clamp(ideal, minChunkSize, Math.max(minChunkSize, maxChunkSize));
  if (chunkSize >= size) chunkSize = Math.ceil(size / 2);
  // Keep the work queue manageable for enormous files (raises segment size only past 512 segments).
  if (Math.ceil(size / chunkSize) > MAX_SEGMENTS) chunkSize = Math.ceil(size / MAX_SEGMENTS);

  const chunks = [];
  let start = 0;
  let index = 0;
  while (start < size) {
    const end = Math.min(size - 1, start + chunkSize - 1);
    chunks.push({ index, start, end, received: 0, status: "pending" });
    start = end + 1;
    index += 1;
  }
  return chunks;
}

export function isChunkComplete(chunk, totalSize = null) {
  if (!chunk) return true;
  if (chunk.status === "completed") return true;
  const length = chunkLength(chunk, totalSize);
  if (length === null) return false;
  return chunk.received >= length;
}
