import { cp, mkdir, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";

const source = new URL("../public/", import.meta.url),
  output = new URL("../dist/", import.meta.url);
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
