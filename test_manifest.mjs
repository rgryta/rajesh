import test from "node:test";
import assert from "node:assert/strict";
import { manifestResponse } from "./public/assets.js";

test("offline metadata reads the verified model cache without a network request", async () => {
  const saved = {
    self: globalThis.self,
    caches: globalThis.caches,
    fetch: globalThis.fetch,
  };
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  let online = false,
    requests = 0,
    mode = "success",
    hasCache = true;
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  globalThis.self = { location: { href: "http://127.0.0.1:8768/worker.js" } };
  globalThis.caches = {
    async open() {
      return {
        async match(url) {
          assert.equal(url, "http://127.0.0.1:8768/manifest.json");
          return hasCache
            ? new Response(JSON.stringify({ version: "cached" }))
            : undefined;
        },
      };
    },
  };
  globalThis.fetch = async () => {
    requests++;
    if (mode === "error") throw new Error("Network failed");
    return new Response(JSON.stringify({ version: "network" }));
  };
  try {
    assert.equal((await (await manifestResponse()).json()).version, "cached");
    assert.equal(requests, 0);
    online = true;
    assert.equal((await (await manifestResponse()).json()).version, "network");
    assert.equal(requests, 1);
    mode = "error";
    assert.equal((await (await manifestResponse()).json()).version, "cached");
    online = false;
    hasCache = false;
    await assert.rejects(() => manifestResponse(), /Prepare offline/);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    if (descriptor) Object.defineProperty(navigator, "onLine", descriptor);
    else delete navigator.onLine;
  }
});
