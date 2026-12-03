import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { asset, setManifest, missingCachedAssets } from "./public/assets.js";

const hash = async (b) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", b)).toString("hex");
test("compressed chunks are verified, reassembled losslessly and cached for offline use", async () => {
  const saved = {
    self: globalThis.self,
    caches: globalThis.caches,
    fetch: globalThis.fetch,
  };
  const stored = new Map(),
    network = new Map();
  let calls = 0;
  globalThis.self = {
    location: { href: "https://example.test/rajesh/worker.js" },
  };
  globalThis.caches = {
    async open() {
      return {
        async match(k) {
          return stored.get(k)?.clone();
        },
        async put(k, v) {
          stored.set(k, v);
        },
        async delete(k) {
          return stored.delete(k);
        },
      };
    },
  };
  globalThis.fetch = async (url) => {
    calls++;
    return new Response(network.get(url.href));
  };
  try {
    const pieces = [Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5)],
      all = Uint8Array.of(1, 2, 3, 4, 5),
      parts = [];
    for (const raw of pieces) {
      const packed = gzipSync(raw),
        sha256 = await hash(packed),
        url = `https://raw.githubusercontent.com/rgryta/rajesh/${"1".repeat(40)}/model-chunks/${sha256}.gz`;
      network.set(url, packed);
      parts.push({
        url,
        bytes: packed.length,
        sha256,
        decoded_bytes: raw.length,
        decoded_sha256: await hash(raw),
      });
    }
    const expected = { bytes: all.length, sha256: await hash(all), parts };
    setManifest({ files: { "model.weights": expected } });
    assert.deepEqual(await asset("model.weights"), all);
    assert.equal(calls, 2);
    assert.deepEqual(await missingCachedAssets(), []);
    globalThis.fetch = async () => {
      throw new Error("Offline");
    };
    assert.deepEqual(await asset("model.weights"), all);
    globalThis.fetch = async (url) => new Response(network.get(url.href));
    const malformed = structuredClone(expected);
    malformed.parts[0].decoded_bytes++;
    setManifest({ files: { invalid: malformed } });
    await assert.rejects(() => asset("invalid"), /Invalid chunk length/);
    const corrupt = structuredClone(expected);
    corrupt.parts[0].sha256 = "0".repeat(64);
    setManifest({ files: { corrupt } });
    await assert.rejects(() => asset("corrupt"), /Chunk checksum mismatch/);
    const decoded = structuredClone(expected);
    decoded.parts[0].decoded_sha256 = "0".repeat(64);
    setManifest({ files: { decoded } });
    await assert.rejects(
      () => asset("decoded"),
      /Decoded chunk checksum mismatch/,
    );
    setManifest({ files: { whole: { ...expected, sha256: "0".repeat(64) } } });
    await assert.rejects(() => asset("whole"), /^Error: Checksum mismatch/);
    const unsafe = structuredClone(expected);
    unsafe.parts[0].url = "https://untrusted.example/chunk.gz";
    setManifest({ files: { unsafe } });
    await assert.rejects(() => asset("unsafe"), /Invalid chunk manifest/);
    const bomb = structuredClone(expected);
    bomb.parts[0].decoded_bytes = 1;
    bomb.bytes = 3;
    setManifest({ files: { bomb } });
    await assert.rejects(() => asset("bomb"), /Oversized asset/);
    network.set(parts[0].url, new Uint8Array(parts[0].bytes - 1));
    setManifest({ files: { truncated: expected } });
    await assert.rejects(() => asset("truncated"), /Incomplete asset/);
    assert.equal(stored.size, 1);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});
