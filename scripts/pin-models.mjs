import { readFile, writeFile } from "node:fs/promises";
const revision = process.argv[2];
if (!/^[a-f0-9]{40}$/.test(revision ?? ""))
  throw new Error("Provide the full immutable model-chunk commit SHA");
const path = new URL("../public/manifest.json", import.meta.url),
  manifest = JSON.parse(await readFile(path, "utf8"));
const index = JSON.parse(
  await readFile(
    new URL("../model-chunks/index.json", import.meta.url),
    "utf8",
  ),
);
for (const [path, model] of Object.entries(index.models)) {
  const expected = manifest.files[path];
  if (expected.sha256 !== model.sha256 || expected.bytes !== model.bytes)
    throw new Error(`Original model mismatch: ${path}`);
  expected.parts = model.parts.map(({ path, ...part }) => ({
    ...part,
    url: `https://raw.githubusercontent.com/rgryta/rajesh/${revision}/${path}`,
  }));
}
manifest.model_chunk_revision = revision;
manifest.transport =
  "Lossless gzip chunks in ordinary Git; original model SHA-256 verified after reassembly. No LFS.";
await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
console.log(`Pinned model downloads to ${revision}`);
