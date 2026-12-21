import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Sha256 } from "../../src/sha256.js";

function expected(data) {
  return createHash("sha256").update(data).digest("hex");
}

test("SHA-256 known vectors", () => {
  assert.equal(Sha256.hash(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(Sha256.hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(
    Sha256.hash("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
  );
});

test("SHA-256 matches Node crypto for many lengths and split updates", () => {
  for (let length = 0; length <= 300; length += 1) {
    const data = randomBytes(length);
    const hasher = new Sha256();
    let offset = 0;
    while (offset < data.length) {
      const take = Math.min(data.length - offset, 1 + ((offset * 7 + length) % 37));
      hasher.update(data.subarray(offset, offset + take));
      offset += take;
    }
    assert.equal(hasher.hex(), expected(data), `length ${length}`);
  }
});

test("SHA-256 handles large buffers and 64-byte boundaries", () => {
  for (const length of [63, 64, 65, 127, 128, 129, 1024 * 1024 + 17]) {
    const data = randomBytes(length);
    assert.equal(Sha256.hash(data), expected(data), `length ${length}`);
  }
});

test("SHA-256 accepts strings, ArrayBuffers and typed-array views", () => {
  const bytes = randomBytes(128);
  const padded = Buffer.concat([Buffer.alloc(7), bytes, Buffer.alloc(3)]);
  assert.equal(Sha256.hash(padded.subarray(7, 7 + bytes.length)), expected(bytes));
  assert.equal(Sha256.hash(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), expected(bytes));
  assert.equal(Sha256.hash("hello"), expected("hello"));
});

test("SHA-256 refuses updates after finalization", () => {
  const hasher = new Sha256();
  hasher.update("a");
  hasher.digest();
  assert.throws(() => hasher.update("b"), /already finalized/i);
});
