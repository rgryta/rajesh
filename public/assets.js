export const MODEL_CACHE = "rajesh-v2-full-verified-1";
let manifest;
export const warnings = [];
export function setManifest(value) {
  manifest = value;
}
export function assetKey(path) {
  return `${new URL(path, self.location.href).href}?sha256=${manifest.files[path].sha256}`;
}

export async function manifestResponse() {
  const url = new URL("./manifest.json", self.location.href);
  let networkError;
  if (navigator.onLine !== false) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok)
        throw new Error(`Model manifest: HTTP ${response.status}`);
      return response;
    } catch (error) {
      networkError = error;
    }
  }
  const saved = await (await caches.open(MODEL_CACHE)).match(url.href);
  if (saved) return saved;
  throw (
    networkError ??
    new Error(
      "Model inventory is unavailable offline. Prepare offline before disconnecting.",
    )
  );
}

export async function asset(path, progress = () => {}) {
  const expected = manifest?.files[path];
  if (
    !expected ||
    !Number.isSafeInteger(expected.bytes) ||
    expected.bytes < 0 ||
    expected.bytes > 2 ** 31
  )
    throw new Error(`Invalid asset manifest: ${path}`);
  let cache;
  try {
    cache = await caches.open(MODEL_CACHE);
  } catch (error) {
    warnings.push(`Cache unavailable: ${error.message}`);
  }
  const key = assetKey(path);
  let response;
  try {
    response = await cache?.match(key);
  } catch (error) {
    warnings.push(`Cache read unavailable: ${error.message}`);
  }
  const cached = Boolean(response);
  if (!response)
    response = await fetch(new URL(expected.url ?? path, self.location.href), {
      cache: "no-store",
    });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const bytes = new Uint8Array(expected.bytes),
    reader = response.body.getReader();
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > bytes.length)
      throw new Error(`Oversized asset: ${path}`);
    bytes.set(value, loaded);
    loaded += value.length;
    progress({
      phase: "download",
      message: `${cached ? "Reading cached" : "Downloading"} ${path}`,
      loaded,
      total: bytes.length,
    });
  }
  if (loaded !== bytes.length) throw new Error(`Incomplete asset: ${path}`);
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== expected.sha256) {
    await cache?.delete(key);
    throw new Error(`Checksum mismatch: ${path}`);
  }
  if (!cached && cache) {
    try {
      const type = /\.(?:mjs|js)$/.test(path)
        ? "text/javascript"
        : path.endsWith(".wasm")
          ? "application/wasm"
          : "application/octet-stream";
      await cache.put(
        key,
        new Response(bytes, {
          headers: {
            "Content-Type": type,
            "Cross-Origin-Resource-Policy": "same-origin",
          },
        }),
      );
    } catch (error) {
      warnings.push(`${path}: ${error.message}`);
      progress({
        phase: "cache",
        message:
          "Storage could not retain this asset. Conversion can continue; offline use is not guaranteed.",
      });
    }
  }
  return bytes;
}

export async function missingCachedAssets() {
  const cache = await caches.open(MODEL_CACHE),
    missing = [];
  for (const path of Object.keys(manifest.files))
    if (!(await cache.match(assetKey(path)))) missing.push(path);
  return missing;
}
