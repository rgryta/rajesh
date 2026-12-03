import test from "node:test";
import assert from "node:assert/strict";
import {
  asset,
  setManifest,
  missingCachedAssets,
  warnings,
} from "./public/assets.js";

const hash = async (bytes) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");

test("asset verification handles inline-only models, caching failures and corruption without weakening checks", async () => {
  const saved = {
    self: globalThis.self,
    caches: globalThis.caches,
    fetch: globalThis.fetch,
  };
  const stored = new Map(),
    progress = [];
  let downloads = 0,
    lastUrl,
    mode = "normal",
    body = new Uint8Array(0);
  const cache = {
    async match(key) {
      if (mode === "read-error") throw new Error("Storage unavailable");
      return stored.get(key)?.clone();
    },
    async put(key, response) {
      if (mode === "quota") throw new Error("Quota exceeded");
      stored.set(key, response);
    },
    async delete(key) {
      return stored.delete(key);
    },
  };
  globalThis.self = { location: { href: "http://127.0.0.1:8768/worker.js" } };
  globalThis.caches = {
    async open() {
      if (mode === "open-error") throw new Error("Storage prohibited");
      return cache;
    },
  };
  globalThis.fetch = async (url) => {
    lastUrl = url.href;
    downloads++;
    return new Response(body);
  };
  try {
    setManifest({
      files: { "empty.weights": { bytes: 0, sha256: await hash(body) } },
    });
    assert.equal(
      (await asset("empty.weights", (value) => progress.push(value)))
        .byteLength,
      0,
    );
    assert.equal(downloads, 1);
    assert.deepEqual(await missingCachedAssets(), []);
    assert.equal((await asset("empty.weights")).byteLength, 0);
    assert.equal(downloads, 1);
    body = Uint8Array.of(1, 2, 3);
    for (const failure of ["open-error", "quota", "read-error"]) {
      mode = failure;
      setManifest({
        files: { "test.wasm": { bytes: 3, sha256: await hash(body) } },
      });
      assert.deepEqual(
        await asset("test.wasm", (value) => progress.push(value)),
        body,
      );
    }
    assert.ok(warnings.length >= 3);
    mode = "normal";
    setManifest({
      files: { "test.mjs": { bytes: 3, sha256: await hash(body) } },
    });
    await asset("test.mjs");
    const script = Array.from(stored.entries()).find(([key]) =>
      key.includes("test.mjs"),
    )[1];
    assert.equal(script.headers.get("Content-Type"), "text/javascript");
    setManifest({ files: { corrupt: { bytes: 3, sha256: "0".repeat(64) } } });
    await assert.rejects(() => asset("corrupt"), /Checksum mismatch/);
    setManifest({
      files: { oversized: { bytes: 2, sha256: await hash(body) } },
    });
    await assert.rejects(() => asset("oversized"), /Oversized/);
    await assert.rejects(() => asset("unknown"), /Invalid asset/);
    setManifest({
      files: {
        "remote.weights": {
          bytes: 3,
          sha256: await hash(body),
          url: "http://127.0.0.1:8768/companion/weights",
        },
      },
    });
    assert.deepEqual(await asset("remote.weights"), body);
    assert.equal(lastUrl, "http://127.0.0.1:8768/companion/weights");
    assert.ok(
      Array.from(stored.keys()).some((key) =>
        key.includes("/remote.weights?sha256="),
      ),
    );
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
