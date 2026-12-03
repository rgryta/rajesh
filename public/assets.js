export const MODEL_CACHE = "rajesh-v2-full-verified-1";
let manifest;
export const warnings = [];
export function setManifest(value) {
  manifest = value;
}
export function assetKey(path) {
  return `${new URL(path, self.location.href).href}?sha256=${manifest.files[path].sha256}`;
}
const digest = async (bytes) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");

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
async function read(response, target, label, progress) {
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) {
    if (target.length) throw new Error(`Incomplete asset: ${label}`);
    return;
  }
  let loaded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > target.length)
        throw new Error(`Oversized asset: ${label}`);
      target.set(value, loaded);
      loaded += value.length;
      progress(loaded);
    }
    if (loaded !== target.length) throw new Error(`Incomplete asset: ${label}`);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
function validateParts(expected, path) {
  if (expected.parts === undefined) return;
  if (!Array.isArray(expected.parts) || !expected.parts.length)
    throw new Error(`Invalid chunk manifest: ${path}`);
  let total = 0;
  for (const part of expected.parts) {
    if (
      !Number.isSafeInteger(part.bytes) ||
      part.bytes <= 0 ||
      part.bytes > 33 * 1024 ** 2 ||
      !Number.isSafeInteger(part.decoded_bytes) ||
      part.decoded_bytes <= 0 ||
      part.decoded_bytes > 32 * 1024 ** 2 ||
      !/^https:\/\/raw\.githubusercontent\.com\/rgryta\/rajesh\/[a-f0-9]{40}\/model-chunks\/[a-f0-9]{64}\.gz$/.test(
        part.url,
      ) ||
      !/^[a-f0-9]{64}$/.test(part.sha256) ||
      !/^[a-f0-9]{64}$/.test(part.decoded_sha256)
    )
      throw new Error(`Invalid chunk manifest: ${path}`);
    total += part.decoded_bytes;
  }
  if (total !== expected.bytes)
    throw new Error(`Invalid chunk length: ${path}`);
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
  validateParts(expected, path);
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
  const cached = Boolean(response),
    bytes = new Uint8Array(expected.bytes);
  const report = (loaded, message) =>
    progress({ phase: "download", message, loaded, total: bytes.length });
  if (!cached && expected.parts) {
    if (typeof DecompressionStream !== "function")
      throw new Error(
        "This browser needs gzip DecompressionStream support to load the model.",
      );
    let offset = 0;
    for (const [index, part] of expected.parts.entries()) {
      const label = `${path} · chunk ${index + 1}/${expected.parts.length}`;
      const packed = new Uint8Array(part.bytes);
      const response = await fetch(new URL(part.url), {
        cache: "no-store",
        credentials: "omit",
        mode: "cors",
      });
      await read(response, packed, label, (loaded) =>
        report(
          offset + (part.decoded_bytes * loaded) / part.bytes,
          `Downloading ${label}`,
        ),
      );
      if ((await digest(packed)) !== part.sha256)
        throw new Error(`Chunk checksum mismatch: ${label}`);
      const decoded = bytes.subarray(offset, offset + part.decoded_bytes);
      const stream = new Response(packed).body.pipeThrough(
        new DecompressionStream("gzip"),
      );
      await read(new Response(stream), decoded, label, () => {});
      if ((await digest(decoded)) !== part.decoded_sha256)
        throw new Error(`Decoded chunk checksum mismatch: ${label}`);
      offset += decoded.length;
      report(offset, `Verified ${label}`);
    }
  } else {
    response ??= await fetch(
      new URL(expected.url ?? path, self.location.href),
      { cache: "no-store" },
    );
    await read(response, bytes, path, (loaded) =>
      report(loaded, `${cached ? "Reading cached" : "Downloading"} ${path}`),
    );
  }
  if ((await digest(bytes)) !== expected.sha256) {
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
