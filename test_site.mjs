import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const scope = "https://example.test/rajesh/";
const key = (value) =>
  typeof value === "string" ? new URL(value, scope).href : value.url;
async function worker() {
  const handlers = new Map(),
    storage = new Map();
  let online = true,
    downloads = 0;
  const cache = async (name) => {
    if (!storage.has(name)) storage.set(name, new Map());
    const entries = storage.get(name);
    return {
      async match(request) {
        return entries.get(key(request))?.clone();
      },
      async put(request, response) {
        entries.set(key(request), response);
      },
      async addAll() {},
    };
  };
  const context = {
    URL,
    Headers,
    Response,
    console,
    caches: { open: cache },
    fetch: async (request) => {
      downloads++;
      if (!online) throw new Error("Offline");
      const url = key(request);
      if (url === scope + "manifest.json")
        return new Response(
          JSON.stringify({ files: { "vendor/test.wasm": { sha256: "123" } } }),
          { headers: { "Content-Type": "application/json" } },
        );
      return new Response(url.endsWith("credits.html") ? "credits" : "index", {
        headers: { "Content-Type": "text/html" },
      });
    },
    self: {
      registration: { scope },
      location: { origin: "https://example.test" },
      addEventListener: (name, fn) => handlers.set(name, fn),
    },
  };
  vm.runInNewContext(
    readFileSync(new URL("./public/sw.js", import.meta.url), "utf8"),
    context,
  );
  return {
    storage,
    cache,
    offline() {
      online = false;
    },
    get downloads() {
      return downloads;
    },
    async request(path, mode = "cors") {
      let response;
      handlers.get("fetch")({
        request: { url: new URL(path, scope).href, method: "GET", mode },
        respondWith(value) {
          response = value;
        },
      });
      return response;
    },
  };
}
test("Pages subpaths receive isolation headers and offline navigation keeps pages separate", async () => {
  const w = await worker();
  const first = await w.request("./", "navigate");
  assert.equal(first.headers.get("Cross-Origin-Opener-Policy"), "same-origin");
  assert.equal(
    first.headers.get("Cross-Origin-Embedder-Policy"),
    "require-corp",
  );
  assert.equal(await first.text(), "index");
  assert.equal(
    await (await w.request("credits.html", "navigate")).text(),
    "credits",
  );
  w.offline();
  assert.equal(await (await w.request("./", "navigate")).text(), "index");
  assert.equal(
    await (await w.request("credits.html", "navigate")).text(),
    "credits",
  );
});
test("offline runtime lookup is scoped to the project path and verified model cache", async () => {
  const w = await worker();
  await w.request("manifest.json");
  const cache = await w.cache("rajesh-v2-full-verified-1");
  await cache.put(
    scope + "vendor/test.wasm?sha256=123",
    new Response(Uint8Array.of(0, 97, 115, 109), {
      headers: { "Content-Type": "application/wasm" },
    }),
  );
  w.offline();
  assert.equal(
    (await (await w.request("manifest.json")).json()).files["vendor/test.wasm"]
      .sha256,
    "123",
  );
  const before = w.downloads,
    response = await w.request("vendor/test.wasm");
  assert.equal(response.headers.get("Content-Type"), "application/wasm");
  assert.deepEqual(
    new Uint8Array(await response.arrayBuffer()),
    Uint8Array.of(0, 97, 115, 109),
  );
  assert.equal(w.downloads, before);
});
test("PWA resources are relative and no protected songs or model binaries are needed in Git", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("./public/app.webmanifest", import.meta.url), "utf8"),
  );
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.start_url, "./");
  assert.ok(manifest.icons.every((i) => i.src.startsWith("./")));
  const html = readFileSync(
    new URL("./public/index.html", import.meta.url),
    "utf8",
  );
  assert.ok(!html.includes("saved-test"));
  assert.ok(!html.includes('href="/'));
  assert.ok(html.includes('class="vinyl"'));
  assert.ok(html.includes("Now starring"));
  const app = readFileSync(new URL("./public/app.js", import.meta.url), "utf8");
  const ids = new Set(
    Array.from(html.matchAll(/id="([^"]+)"/g), (match) => match[1]),
  );
  for (const match of app.matchAll(/\$\("([^"]+)"\)/g))
    assert.ok(ids.has(match[1]), `Missing UI control: ${match[1]}`);
  assert.equal(ids.size, Array.from(html.matchAll(/id="([^"]+)"/g)).length);
  const worker = readFileSync(
    new URL("./public/sw.js", import.meta.url),
    "utf8",
  );
  for (const path of ["style.css?v=studio-1", "app.js?v=compact-1"]) {
    assert.ok(html.includes(path));
    assert.ok(worker.includes(path));
  }
  assert.equal(
    readFileSync(new URL("./.gitattributes", import.meta.url), "utf8").split(
      "\n",
    )[0],
    "* -filter",
  );
});
