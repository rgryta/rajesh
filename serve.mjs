import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve, sep, extname } from "node:path";

const root = await realpath(
  fileURLToPath(new URL("./public/", import.meta.url)),
);
const port = Number(process.env.PORT ?? 8769),
  base = process.env.BASE_PATH ?? "/";
if (
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535 ||
  !/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base)
)
  throw new Error("Invalid PORT or BASE_PATH");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
createServer(async (request, response) => {
  try {
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405).end();
      return;
    }
    if (
      ![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host)
    ) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (!url.pathname.startsWith(base)) {
      response.writeHead(404).end();
      return;
    }
    const relative = decodeURIComponent(url.pathname.slice(base.length));
    const file = await realpath(resolve(root, relative || "index.html"));
    if (!file.startsWith(root + sep)) {
      response.writeHead(403).end();
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[extname(file)] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "no-cache",
    });
    if (request.method === "HEAD") response.end();
    else
      createReadStream(file)
        .on("error", () => response.destroy())
        .pipe(response);
  } catch (error) {
    response.writeHead(error.code === "ENOENT" ? 404 : 400).end();
  }
}).listen(port, "127.0.0.1", () =>
  console.log(`Static site: http://127.0.0.1:${port}${base}`),
);
