import { open, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import assert from "node:assert/strict";

const source = resolve(process.argv[2] ?? "public");
const root = new URL("../model-chunks/", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("../public/manifest.json", import.meta.url), "utf8"),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const selected = new Set(process.argv.slice(3));
const index = selected.size
  ? JSON.parse(await readFile(new URL("index.json", root), "utf8"))
  : { version: 1, chunk_bytes: 32 * 1024 ** 2, models: {} };
await mkdir(root, { recursive: true });
let originalBytes = 0,
  compressedBytes = 0;
for (const [path, expected] of Object.entries(manifest.files)) {
  if (!path.startsWith("models/") || (selected.size && !selected.has(path)))
    continue;
  const file = await open(join(source, path), "r"),
    modelHash = createHash("sha256"),
    parts = [];
  let offset = 0;
  try {
    while (offset < expected.bytes) {
      const raw = Buffer.alloc(
        Math.min(index.chunk_bytes, expected.bytes - offset),
      );
      let loaded = 0;
      while (loaded < raw.length) {
        const { bytesRead } = await file.read(
          raw,
          loaded,
          raw.length - loaded,
          offset + loaded,
        );
        assert.ok(bytesRead > 0, `Truncated model: ${path}`);
        loaded += bytesRead;
      }
      modelHash.update(raw);
      const packed = gzipSync(raw, { level: 6 });
      assert.ok(packed.length < 33 * 1024 ** 2);
      assert.deepEqual(gunzipSync(packed), raw);
      const sha256 = digest(packed),
        name = sha256 + ".gz";
      try {
        await writeFile(new URL(name, root), packed, { flag: "wx" });
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        assert.equal(digest(await readFile(new URL(name, root))), sha256);
      }
      parts.push({
        path: "model-chunks/" + name,
        bytes: packed.length,
        sha256,
        decoded_bytes: raw.length,
        decoded_sha256: digest(raw),
      });
      offset += raw.length;
      compressedBytes += packed.length;
    }
    assert.equal((await file.stat()).size, expected.bytes);
    assert.equal(
      modelHash.digest("hex"),
      expected.sha256,
      `Original model checksum: ${path}`,
    );
  } finally {
    await file.close();
  }
  originalBytes += offset;
  index.models[path] = {
    bytes: expected.bytes,
    sha256: expected.sha256,
    parts,
  };
  console.log(
    JSON.stringify({
      model: path,
      original_bytes: offset,
      compressed_bytes: parts.reduce((s, p) => s + p.bytes, 0),
      parts: parts.length,
    }),
    true,
  );
}
index.original_bytes = Object.values(index.models).reduce(
  (sum, model) => sum + model.bytes,
  0,
);
index.compressed_bytes = Object.values(index.models).reduce(
  (sum, model) => sum + model.parts.reduce((n, part) => n + part.bytes, 0),
  0,
);
await writeFile(
  new URL("index.json", root),
  JSON.stringify(index, null, 2) + "\n",
);
console.log(
  JSON.stringify({
    original_bytes: originalBytes,
    compressed_bytes: compressedBytes,
    reduction_percent: 100 * (1 - compressedBytes / originalBytes),
  }),
);
