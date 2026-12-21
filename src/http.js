export function parseContentRange(value) {
  if (!value) return null;
  const raw = String(value).trim();
  const unsatisfied = raw.match(/^bytes\s+\*\/(\d+|\*)$/i);
  if (unsatisfied) {
    return {
      start: null,
      end: null,
      total: unsatisfied[1] === "*" ? null : Number(unsatisfied[1])
    };
  }
  const match = raw.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === "*" ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null;
  return { start, end, total };
}

export function parseContentLength(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function isRetryableHttpStatus(status) {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599 && status !== 501 && status !== 505);
}

/**
 * Exponential backoff with bounded jitter.
 */
export function computeBackoffDelay(attempt, baseMs, maxMs, random = Math.random) {
  const exponent = Math.max(0, Math.min(30, Math.floor(attempt)));
  const raw = Math.min(maxMs, baseMs * 2 ** exponent);
  const jitter = 0.8 + Math.min(1, Math.max(0, random())) * 0.4;
  return Math.max(0, Math.round(Math.min(maxMs, raw * jitter)));
}

export function normalizeSha256(value) {
  if (!value || typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^sha-?256[:=-]\s*/i, "").replace(/\s+/g, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(cleaned) ? cleaned : null;
}

export function bytesToHex(bytes) {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function base64ToHex(value) {
  try {
    const binary = atob(String(value).replace(/\s+/g, ""));
    if (binary.length !== 32) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytesToHex(bytes);
  } catch {
    return null;
  }
}

/**
 * Look for a SHA-256 checksum advertised by the server. Supports RFC 3230
 * Digest / Repr-Digest / Content-Digest (base64) and common checksum headers.
 * Header keys must be lowercase.
 */
export function expectedSha256FromHeaders(headers) {
  if (!headers) return null;
  const get = (name) => headers[name] ?? headers[name.toLowerCase()] ?? null;

  const direct = get("x-checksum-sha256");
  if (direct) {
    const hex = normalizeSha256(direct);
    if (hex) return hex;
    const b64 = normalizeSha256(base64ToHex(direct));
    if (b64) return b64;
  }
  const amz = get("x-amz-checksum-sha256");
  if (amz) {
    const hex = normalizeSha256(amz) || normalizeSha256(base64ToHex(amz));
    if (hex) return hex;
  }
  for (const name of ["repr-digest", "digest", "content-digest"]) {
    const header = get(name);
    if (!header) continue;
    const match = String(header).match(/(?:^|[,;]\s*)sha-256\s*=\s*:?([^,;\s]+?):?(?=,|;|$)/i);
    if (!match) continue;
    const token = match[1].replace(/^"|"$/g, "");
    const hex = normalizeSha256(token) || normalizeSha256(base64ToHex(token));
    if (hex) return hex;
  }
  return null;
}

export function errorMessageForStatus(status, statusText) {
  if (status === 404) return "File not found (HTTP 404).";
  if (status === 401 || status === 403) return `Access denied (HTTP ${status}). The file may require a signed-in session.`;
  if (status === 429) return "The server is rate-limiting requests (HTTP 429).";
  if (status === 416) return "The server rejected the requested byte range (HTTP 416).";
  if (status >= 500) return `Server error (HTTP ${status}${statusText ? ` ${statusText}` : ""}).`;
  return `Request failed (HTTP ${status}${statusText ? ` ${statusText}` : ""}).`;
}
