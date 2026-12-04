import test from "node:test";
import assert from "node:assert/strict";
import { modelSpec, precisionManifest } from "./public/precision.js";

function fixture() {
  const manifest = {
    model_weights: {
      source: ["source.onnx.weights"],
      generate: ["generate.onnx.weights"],
      "generate-low": ["generate.onnx.weights", "generate-low.onnx.weights"],
      vocoder: ["vocoder.onnx.weights"],
    },
    files: {},
    precisions: {
      q8: {
        models: {
          generate: {
            graph: "models/q8/generate.onnx",
            weights: [
              {
                path: "generate.onnx.weights",
                asset: "models/q8/generate.onnx.weights",
              },
            ],
          },
        },
      },
    },
  };
  for (const name of Object.keys(manifest.model_weights))
    for (const path of [
      modelSpec(manifest, name).graph,
      ...modelSpec(manifest, name).weights.map((w) => w.asset),
    ])
      manifest.files[path] = { bytes: 10, sha256: "0".repeat(64) };
  for (const path of [
    "models/q8/generate.onnx",
    "models/q8/generate.onnx.weights",
    "seed/noise.f32",
    "seed/noise-low.f32",
    "seed/times.f32",
    "vendor/runtime.wasm",
  ])
    manifest.files[path] = { bytes: 5, sha256: "1".repeat(64) };
  return manifest;
}
test("Q8 replaces only the generator and never silently falls back on a lower-buffer model", () => {
  const m = fixture();
  assert.equal(modelSpec(m, "generate", "q8").graph, "models/q8/generate.onnx");
  assert.deepEqual(
    modelSpec(m, "vocoder", "q8"),
    modelSpec(m, "vocoder", "fp32"),
  );
  assert.deepEqual(
    modelSpec(m, "source", "q8"),
    modelSpec(m, "source", "fp32"),
  );
  assert.throws(
    () => modelSpec(m, "generate-low", "q8"),
    /Desktop GPU profile/,
  );
  assert.throws(
    () => modelSpec(m, "generate", "q4"),
    /Invalid model precision/,
  );
  delete m.precisions;
  assert.throws(() => modelSpec(m, "generate", "q8"), /unavailable/);
});
test("offline preparation and size inventory include only the selected precision dependencies", () => {
  const m = fixture(),
    before = JSON.stringify(m),
    fp32 = precisionManifest(m),
    q8 = precisionManifest(m, "q8");
  assert.ok(fp32.files["models/generate.onnx.weights"]);
  assert.ok(fp32.files["models/generate-low.onnx"]);
  assert.ok(!fp32.files["models/q8/generate.onnx"]);
  assert.ok(q8.files["models/q8/generate.onnx.weights"]);
  assert.ok(!q8.files["models/generate.onnx.weights"]);
  assert.ok(!q8.files["models/generate-low.onnx"]);
  assert.ok(!q8.files["seed/noise-low.f32"]);
  for (const path of [
    "models/source.onnx.weights",
    "models/vocoder.onnx.weights",
    "vendor/runtime.wasm",
    "seed/noise.f32",
  ])
    assert.ok(q8.files[path]);
  assert.equal(JSON.stringify(m), before);
  delete m.files["models/q8/generate.onnx.weights"];
  assert.throws(() => precisionManifest(m, "q8"), /Missing q8 asset/);
});
