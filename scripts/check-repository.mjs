import { execFileSync } from "node:child_process";
import { open, stat, readFile } from "node:fs/promises";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean),
  tracked = new Set(files),
  parts = new Map();
if (tracked.has("model-chunks/index.json")) {
  const index = JSON.parse(await readFile("model-chunks/index.json", "utf8"));
  const manifest = JSON.parse(await readFile("public/manifest.json", "utf8"));
  for (const [path, model] of Object.entries(index.models)) {
    if (
      model.sha256 !== manifest.files[path]?.sha256 ||
      model.bytes !== manifest.files[path]?.bytes
    )
      throw new Error(`Model index mismatch: ${path}`);
    let length = 0;
    for (const part of model.parts) {
      if (
        part.path !== `model-chunks/${part.sha256}.gz` ||
        !/^model-chunks\/[a-f0-9]{64}\.gz$/.test(part.path) ||
        !Number.isSafeInteger(part.bytes) ||
        part.bytes <= 0 ||
        part.bytes > 33 * 1024 ** 2 ||
        !Number.isSafeInteger(part.decoded_bytes) ||
        part.decoded_bytes <= 0 ||
        part.decoded_bytes > 32 * 1024 ** 2 ||
        !tracked.has(part.path)
      )
        throw new Error(`Invalid model chunk: ${part.path}`);
      parts.set(part.path, part);
      length += part.decoded_bytes;
    }
    if (length !== model.bytes)
      throw new Error(`Model length mismatch: ${path}`);
  }
}
for (const path of files) {
  if (/\.(?:onnx|weights|pth|pt|safetensors|wav|mp3|flac|npz)$/.test(path))
    throw new Error(`Unpacked model or recording must not be tracked: ${path}`);
  const part = parts.get(path);
  if (path.startsWith("model-chunks/") && path.endsWith(".gz") && !part)
    throw new Error(`Unindexed model chunk: ${path}`);
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      part &&
      execFileSync("git", ["ls-files", "-v", "--", path], {
        encoding: "utf8",
      }).startsWith("S ")
    )
      continue;
    throw error;
  }
  if (info.size > 50 * 1024 ** 2 || (part && info.size !== part.bytes))
    throw new Error(`Invalid file size: ${path}`);
  const file = await open(path, "r");
  try {
    const prefix = Buffer.alloc(200);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    if (
      prefix
        .subarray(0, bytesRead)
        .toString()
        .startsWith("version https://git-lfs.github.com/spec/v1\n")
    )
      throw new Error(`LFS pointer forbidden: ${path}`);
  } finally {
    await file.close();
  }
}
const attrs = execFileSync("git", ["check-attr", "-z", "filter", "--stdin"], {
  input: files.join("\0") + "\0",
  encoding: "utf8",
}).split("\0");
for (let i = 0; i < attrs.length - 1; i += 3)
  if (attrs[i + 2] !== "unset")
    throw new Error(`Git filters must be disabled: ${attrs[i]}`);
console.log(
  `Checked ${files.length} files: no unpacked weights, recordings, LFS pointers or filters. ${parts.size} indexed compressed chunks.`,
);
