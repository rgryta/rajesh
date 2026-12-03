import { execFileSync } from "node:child_process";
import { open, stat } from "node:fs/promises";

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
for (const path of files) {
  if (/\.(?:onnx|weights|pth|pt|safetensors|wav|mp3|flac|npz)$/.test(path))
    throw new Error(`Model or recording must not be tracked: ${path}`);
  if ((await stat(path)).size > 50 * 1024 ** 2)
    throw new Error(`File exceeds the ordinary Git size budget: ${path}`);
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
  `Checked ${files.length} files: no model binaries, recordings, LFS pointers or filters.`,
);
