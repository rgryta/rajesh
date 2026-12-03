import { cp, mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";

const source = new URL("../public/", import.meta.url),
  output = new URL("../dist/", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("manifest.json", source), "utf8"),
);
if (!/^[a-f0-9]{40}$/.test(manifest.model_chunk_revision ?? ""))
  throw new Error("Pin model chunks before deploying");
for (const [path, entry] of Object.entries(manifest.files)) {
  if (!path.startsWith("models/")) continue;
  if (
    !entry.parts?.length ||
    entry.parts.reduce((n, p) => n + p.decoded_bytes, 0) !== entry.bytes ||
    entry.parts.some(
      (p) =>
        !p.url.startsWith(
          `https://raw.githubusercontent.com/rgryta/rajesh/${manifest.model_chunk_revision}/model-chunks/`,
        ),
    )
  )
    throw new Error(`Invalid model transport: ${path}`);
}
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(source, output, {
  recursive: true,
  filter: (path) => !path.includes("/public/models"),
});
const hash = createHash("sha256");
for (const entry of (await readdir(source, { withFileTypes: true })).sort(
  (a, b) => a.name.localeCompare(b.name),
)) {
  if (!entry.isFile() || entry.name === "sw.js") continue;
  hash.update(entry.name);
  hash.update(await readFile(new URL(entry.name, source)));
}
const script = await readFile(new URL("sw.js", output), "utf8");
if (!script.includes("rajesh-site-shell-1"))
  throw new Error("Shell cache version marker is missing");
await writeFile(
  new URL("sw.js", output),
  script.replace(
    "rajesh-site-shell-1",
    "rajesh-site-shell-" + hash.digest("hex").slice(0, 16),
  ),
);
await writeFile(new URL(".nojekyll", output), "");
console.log(
  "Static site built in dist/. Compressed model chunks are fetched separately from pinned GitHub raw URLs.",
);
