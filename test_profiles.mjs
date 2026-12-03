import test from "node:test";
import assert from "node:assert/strict";
import { PROFILES, chooseProfile } from "./public/profiles.js";
import { planChunks, assemble, RATE } from "./public/dsp.js";

const MiB = 1024 ** 2;
test("automatic selection preserves desktop and admits only supported lower-buffer limits", () => {
  const desktop = {
    maxStorageBufferBindingSize: 1024 * MiB,
    maxBufferSize: 1024 * MiB,
  };
  const low = {
    maxStorageBufferBindingSize: 128 * MiB,
    maxBufferSize: 256 * MiB,
  };
  assert.equal(chooseProfile("auto", desktop).id, "desktop");
  assert.equal(chooseProfile("auto", low).id, "low");
  assert.equal(chooseProfile("low", desktop).id, "low");
  assert.throws(() => chooseProfile("desktop", low));
  assert.throws(() =>
    chooseProfile("auto", { ...low, maxBufferSize: 128 * MiB }),
  );
  assert.throws(() => chooseProfile("native", desktop));
  assert.ok(2 * 12 * PROFILES.low.state_shape[2] ** 2 * 4 < 128 * MiB);
});
test("four-second windows preserve timing and the final context across short and full songs", () => {
  const p = PROFILES.low;
  for (const length of [
    8 * RATE,
    8 * RATE + 1,
    20.3 * RATE,
    181 * RATE,
    600 * RATE,
  ]) {
    const chunks = planChunks(
      length,
      p.chunk_samples,
      p.minimum_context_samples,
    );
    assert.equal(chunks.at(-1).end, length);
    for (const c of chunks) assert.equal(c.end - c.start, p.chunk_samples);
  }
  const length = 8 * RATE + 1,
    source = Float32Array.from(
      { length },
      (_, i) => 0.3 * Math.sin(i * 0.0123),
    );
  const chunks = planChunks(length, p.chunk_samples, p.minimum_context_samples);
  const result = assemble(
    chunks.map((c) => source.slice(c.start, c.end)),
    chunks,
    length,
  );
  let maximum = 0;
  for (let i = 0; i < length; i++)
    maximum = Math.max(maximum, Math.abs(source[i] - result[i]));
  assert.ok(maximum < 1e-7);
  assert.throws(() => planChunks(length, 8192, 8192));
  assert.throws(() => planChunks(length, p.chunk_samples, p.chunk_samples + 1));
});
