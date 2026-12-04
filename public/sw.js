const SHELL_CACHE = "rajesh-site-shell-1";
const MODEL_CACHE = "rajesh-v2-full-verified-1";
const SCOPE = self.registration.scope;
const MANIFEST = new URL("manifest.json", SCOPE).href;
const SHELL = [
  "./",
  "./index.html",
  "./style.css?v=studio-1",
  "./app.js?v=compact-1",
  "./assets.js",
  "./profiles.js",
  "./errors.js",
  "./isolation.js",
  "./worker.js?v=compact-1",
  "./precision.js",
  "./dsp.js",
  "./separate.js",
  "./mp3-worker.js",
  "./app.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./credits.html",
  "./vendor/demucs/processor.js",
  "./vendor/demucs/constants.js",
  "./vendor/demucs/fft.js",
  "./vendor/ort.webgpu.bundle.min.mjs",
  "./vendor/ffmpeg/ffmpeg-core.js",
];

function isolated(response) {
  if (!response.status) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      await (await caches.open(SHELL_CACHE)).addAll(SHELL);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

async function respond(request, url) {
  const shell = await caches.open(SHELL_CACHE);
  const models = await caches.open(MODEL_CACHE);
  if (url.href === MANIFEST) {
    try {
      const response = await fetch(request);
      if (!response.ok)
        throw new Error(`Model inventory: HTTP ${response.status}`);
      await models.put(MANIFEST, response.clone());
      return response;
    } catch (error) {
      const saved = await models.match(MANIFEST);
      if (saved) return saved;
      throw error;
    }
  }
  if (request.mode === "navigate") {
    try {
      const response = await fetch(request);
      if (
        response.ok &&
        response.headers.get("Content-Type")?.includes("text/html")
      )
        await shell.put(request, response.clone());
      return response;
    } catch (error) {
      const saved = await shell.match(request);
      if (saved) return saved;
      throw error;
    }
  }
  const cachedShell = await shell.match(request);
  if (cachedShell) return cachedShell;
  const savedManifest = await models.match(MANIFEST);
  if (savedManifest) {
    const manifest = await savedManifest.json();
    const path = url.href.startsWith(SCOPE)
      ? url.href.slice(SCOPE.length)
      : null;
    const entry = manifest.files?.[path];
    if (entry) {
      const saved = await models.match(
        `${new URL(path, SCOPE).href}?sha256=${entry.sha256}`,
      );
      if (saved) return saved;
    }
  }
  return fetch(request);
}
self.addEventListener("fetch", (event) => {
  const request = event.request,
    url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !["http:", "https:"].includes(url.protocol)
  )
    return;
  event.respondWith(respond(request, url).then(isolated));
});
