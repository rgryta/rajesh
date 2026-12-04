import * as ort from "./vendor/ort.webgpu.bundle.min.mjs";
import {
  asset,
  setManifest,
  missingCachedAssets,
  warnings,
  manifestResponse,
} from "./assets.js";
import {
  planChunks,
  decodePitch,
  assemble,
  finish,
  wavBytes,
  RATE,
  CHUNK,
} from "./dsp.js";
import { separate } from "./separate.js";
import { chooseProfile } from "./profiles.js";
import { modelSpec, precisionManifest } from "./precision.js";

let manifest,
  device,
  sessionHandle,
  lastStage,
  profile,
  precision = "fp32";
const timings = {},
  messages = [];
const report = (value) => {
  lastStage = value;
  postMessage({ type: "progress", ...value });
};
for (const level of ["warn", "error"]) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    messages.push({
      level,
      message: args.map(String).join(" ").slice(0, 4000),
    });
    if (messages.length > 12) messages.shift();
  };
}

async function open(name, strict = false, gpuOutput = false) {
  const started = performance.now();
  const spec = modelSpec(manifest, name, precision);
  const model = await asset(spec.graph, report);
  const externalData = [];
  for (const weight of spec.weights)
    externalData.push({
      path: weight.path,
      data: await asset(weight.asset, report),
    });
  const cpuOnly = name === "separator" && profile?.separator_backend === "wasm";
  report({
    phase: "compile",
    message: `Preparing ${name}: ${cpuOnly ? "local WASM CPU (lower-buffer profile)" : strict ? "WebGPU only" : "WebGPU / local WASM"}`,
  });
  sessionHandle = await ort.InferenceSession.create(model, {
    executionProviders: cpuOnly
      ? ["wasm"]
      : strict
        ? ["webgpu"]
        : ["webgpu", "wasm"],
    graphOptimizationLevel: "all",
    externalData,
    ...(strict ? { extra: { session: { disable_cpu_ep_fallback: "1" } } } : {}),
    ...(gpuOutput
      ? { preferredOutputLocation: { next_state: "gpu-buffer" } }
      : {}),
  });
  timings[name + "_load_seconds"] = (performance.now() - started) / 1000;
  return sessionHandle;
}
async function close() {
  if (sessionHandle) {
    await sessionHandle.release();
    sessionHandle = null;
  }
}
async function run(inputs, name) {
  const tensors = {};
  for (const [key, value] of Object.entries(inputs))
    tensors[key] =
      value instanceof ort.Tensor
        ? value
        : new ort.Tensor(value.type ?? "float32", value.data, value.shape);
  let output;
  try {
    output = await sessionHandle.run(tensors);
    const result = await output[name].getData();
    return new result.constructor(result);
  } finally {
    for (const t of Object.values(tensors)) t.dispose();
    if (output) for (const t of Object.values(output)) t.dispose();
  }
}
const tensor = (data, shape, type = "float32") => ({ data, shape, type });
const int64 = (values) =>
  tensor(BigInt64Array.from(values, BigInt), [values.length], "int64");

async function gpu(requested) {
  if (!navigator.gpu)
    throw new Error(
      "WebGPU is unavailable. No native-inference fallback will be used.",
    );
  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter) throw new Error("No WebGPU adapter is available.");
  profile = chooseProfile(requested, adapter.limits);
  modelSpec(manifest, profile.generator, precision);
  report({
    phase: "profile",
    message: `Using ${profile.id === "low" ? "experimental lower-buffer, 4-second" : "desktop, 20.3-second"} windows. ${precision === "q8" ? "Q8 generator weights, mixed FP16/FP32 compute; FP32 vocoder." : "Learned weights remain FP32."}`,
  });
  if (!adapter.features.has("shader-f16"))
    throw new Error("This source encoder requires WebGPU shader-f16 support.");
  device = await adapter.requestDevice({
    requiredFeatures: ["shader-f16"],
    requiredLimits: {
      maxStorageBufferBindingSize: profile.storage_limit,
      maxBufferSize: profile.buffer_limit,
    },
  });
  device.lost.then((info) => {
    if (info.reason !== "destroyed")
      postMessage({
        type: "error",
        message: `GPU device lost: ${info.message}`,
        diagnostics: { lastStage, timings },
      });
  });
  ort.env.webgpu.device = device;
  ort.env.wasm.wasmPaths = new URL("./vendor/", self.location.href).href;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  return {
    vendor: adapter.info?.vendor || "Hidden by browser",
    description: adapter.info?.description || "Hidden by browser",
    features: Array.from(adapter.features),
    requested_device_limits: {
      maxStorageBufferBindingSize: profile.storage_limit,
      maxBufferSize: profile.buffer_limit,
    },
    actual_device_limits: {
      maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
      maxBufferSize: device.limits.maxBufferSize,
    },
    limits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    },
  };
}

async function convert(left, right, mode, requested) {
  const length = left.length,
    started = performance.now(),
    information = await gpu(requested),
    chunks = planChunks(
      length,
      profile.chunk_samples,
      profile.minimum_context_samples,
    );
  if (
    right.length !== length ||
    ![...new Set([left.constructor, right.constructor])].every(
      (x) => x === Float32Array,
    )
  )
    throw new Error("Invalid stereo audio.");
  let source, backing, separation;
  if (mode === "mix") {
    const model = await open("separator");
    const result = await separate(left, right, model, ort, report);
    ({ source, backing, metadata: separation } = result);
    await close();
  } else if (mode === "vocal") {
    source = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const value = (left[i] + right[i]) / 2;
      if (!Number.isFinite(value)) throw new Error("Non-finite source audio.");
      source[i] = value;
    }
    backing = [new Float32Array(length), new Float32Array(length)];
    separation = {
      model: null,
      input: "User-selected isolated vocal; separation skipped explicitly",
    };
  } else throw new Error("Choose a full mix or an isolated vocal.");
  left = null;
  right = null;
  const audio16 = [],
    codes = [],
    pitches = [],
    conditions = [],
    mels = [];
  const voiced = new Uint8Array(Math.ceil((length / RATE) * 100) + 1);
  await open("resample");
  for (let i = 0; i < chunks.length; i++) {
    const { start, end } = chunks[i],
      part = new Float32Array(CHUNK);
    part.set(source.subarray(start, end));
    report({
      phase: "resample",
      message: `Resampling source window ${i + 1}/${chunks.length}`,
    });
    audio16.push(await run({ audio: tensor(part, [1, CHUNK]) }, "audio16"));
  }
  await close();
  await open(manifest.content_model);
  for (let i = 0; i < chunks.length; i++) {
    report({
      phase: "content",
      message: `Extracting source content ${i + 1}/${chunks.length} locally`,
    });
    const values = await run(
      { audio16: tensor(audio16[i], [1, 324800]) },
      "codes",
    );
    const count =
      Math.floor(
        Math.ceil(((chunks[i].end - chunks[i].start) * 16000) / RATE) / 320,
      ) + 1;
    codes.push(values.slice(0, count * 768));
  }
  await close();
  await open("pitch");
  for (let i = 0; i < chunks.length; i++) {
    report({
      phase: "pitch",
      message: `Extracting original pitch ${i + 1}/${chunks.length} locally`,
    });
    const scores = await run(
      { audio16: tensor(audio16[i], [1, 324800]) },
      "salience",
    );
    const f0 = decodePitch(scores, 2031);
    pitches.push(f0);
    audio16[i] = null;
    const { start, end } = chunks[i];
    for (
      let frame = 0;
      frame < Math.min(2031, Math.ceil(((end - start) / RATE) * 100));
      frame++
    ) {
      const at = Math.round((start / RATE) * 100 + frame);
      if (at < voiced.length) voiced[at] = f0[frame] > 1 ? 1 : 0;
    }
  }
  await close();
  if (voiced.reduce((a, b) => a + b, 0) < 100)
    throw new Error("Less than one second of voiced pitch was detected.");
  await open("regulate");
  for (let i = 0; i < chunks.length; i++) {
    const samples = chunks[i].end - chunks[i].start,
      samples16 = Math.ceil((samples * 16000) / RATE),
      frames = Math.floor(samples / 512);
    const lengths = int64([
      Math.floor(samples16 / 320) + 1,
      Math.floor(samples16 / 160) + 1,
      frames,
    ]);
    report({
      phase: "conditioning",
      message: `Building source conditioning ${i + 1}/${chunks.length}`,
    });
    const paddedCodes = new Float32Array(1016 * 768);
    paddedCodes.set(codes[i]);
    const regulated = await run(
      {
        codes: tensor(paddedCodes, [1, 1016, 768]),
        f0: tensor(pitches[i], [1, 2031]),
        lengths,
      },
      "content",
    );
    conditions.push(
      profile.source_frames === 1748
        ? regulated
        : regulated.slice(0, profile.source_frames * 768),
    );
    codes[i] = null;
    pitches[i] = null;
  }
  await close();
  const noise = new Float32Array((await asset(profile.noise, report)).buffer),
    span = new Float32Array((await asset("seed/times.f32", report)).buffer);
  if (
    noise.length !== profile.state_shape.reduce((a, b) => a * b, 1) ||
    span.length !== 51
  )
    throw new Error("Invalid initial-noise tensors.");
  await open(profile.generator, true, true);
  for (let clip = 0; clip < chunks.length; clip++) {
    let state = new ort.Tensor(
        "float32",
        new Float32Array(noise),
        profile.state_shape,
      ),
      time = span[0],
      delta = Math.fround(span[1] - span[0]);
    const content = new ort.Tensor("float32", conditions[clip], [
        1,
        profile.source_frames,
        768,
      ]),
      frames = new ort.Tensor(
        "float32",
        Float32Array.of(
          Math.floor((chunks[clip].end - chunks[clip].start) / 512),
        ),
        [1],
      );
    try {
      for (let step = 0; step < 50; step++) {
        report({
          phase: "diffusion",
          message: `Window ${clip + 1}/${chunks.length} · WebGPU diffusion ${step + 1}/50`,
          window: clip + 1,
          windows: chunks.length,
          step: step + 1,
          totalSteps: 50,
        });
        const t = new ort.Tensor("float32", Float32Array.of(time), [1]),
          dt = new ort.Tensor("float32", Float32Array.of(delta), [1]);
        let output;
        try {
          output = await sessionHandle.run({
            state,
            time: t,
            delta: dt,
            content,
            source_frames: frames,
          });
        } finally {
          t.dispose();
          dt.dispose();
        }
        const previous = state;
        state = output.next_state;
        previous.dispose();
        if (state.location !== "gpu-buffer")
          throw new Error(
            "Diffusion output is not GPU-resident; refusing a silent fallback.",
          );
        time = Math.fround(time + delta);
        if (step + 1 < 50) delta = Math.fround(span[step + 2] - time);
      }
      const all = await state.getData(),
        part = new Float32Array(128 * profile.source_frames);
      for (let c = 0; c < 128; c++)
        part.set(
          all.subarray(
            c * profile.state_shape[2] + manifest.prompt_frames,
            (c + 1) * profile.state_shape[2],
          ),
          c * profile.source_frames,
        );
      for (const value of part)
        if (!Number.isFinite(value))
          throw new Error("Non-finite generated mel.");
      mels.push(part);
      conditions[clip] = null;
    } finally {
      state.dispose();
      content.dispose();
      frames.dispose();
    }
  }
  await close();
  await open("vocoder", true);
  const parts = [];
  for (let clip = 0; clip < chunks.length; clip++) {
    const frames = Math.floor((chunks[clip].end - chunks[clip].start) / 512),
      audio = new Float32Array(chunks[clip].end - chunks[clip].start),
      mel = mels[clip];
    for (let first = 0; first < frames; first += profile.vocoder_chunk_frames) {
      const last = Math.min(frames, first + profile.vocoder_chunk_frames),
        left = Math.max(0, first - 64),
        right = Math.min(frames, last + 64),
        part = new Float32Array(128 * (right - left));
      for (let c = 0; c < 128; c++)
        part.set(
          mel.subarray(
            c * profile.source_frames + left,
            c * profile.source_frames + right,
          ),
          c * (right - left),
        );
      report({
        phase: "vocoder",
        message: `Window ${clip + 1}/${chunks.length} · vocoder ${first}/${frames} frames`,
      });
      const wave = await run(
        { mel: tensor(part, [1, 128, right - left]) },
        "wave",
      );
      const cropped = wave.subarray((first - left) * 512, (last - left) * 512);
      audio.set(
        cropped.subarray(
          0,
          Math.min(cropped.length, audio.length - first * 512),
        ),
        first * 512,
      );
    }
    parts.push(audio);
    mels[clip] = null;
  }
  await close();
  const raw = assemble(parts, chunks, length);
  for (let i = 0; i < parts.length; i++) parts[i] = null;
  report({
    phase: "mix",
    message: "Gain-only vocal leveling and original-backing mix…",
  });
  const result = finish(source, raw, backing, voiced, mode === "vocal");
  const rawWav = wavBytes([raw]),
    dryWav = wavBytes([result.dry]),
    mixWav = wavBytes(result.mix);
  return {
    mixWav,
    dryWav,
    rawWav,
    metrics: {
      version: manifest.version,
      voice: "Rajesh V2",
      processing_profile: profile.id,
      window_seconds: profile.chunk_samples / RATE,
      model_precision:
        precision === "q8"
          ? "Q8 generator MatMul weights; mixed FP16/FP32 compute; FP32 vocoder"
          : "float32; no voice-weight quantization",
      precision_id: precision,
      precision_scope:
        precision === "q8"
          ? "132 constant MatMul weights quantized in blocks of 32; selected sensitive operations and Euler state updates remain FP32. Source/pitch/separation and vocoder unchanged. Not per-layer speed-tuned."
          : "Unchanged FP32 reference model",
      mobile_device_validated: false,
      duration_seconds: length / RATE,
      samples: length,
      windows: chunks.length,
      steps_per_window: 50,
      source_features: "Extracted afresh from this file in the browser",
      source_pitch: "RMVPE; no transposition or automatic F0 adjustment",
      reference: "Fixed approved Sleigh reference conditioning",
      separation: {
        ...separation,
        neural_backend:
          mode === "mix" && profile.separator_backend === "wasm"
            ? "local WASM CPU (explicit lower-buffer profile)"
            : separation.neural_backend,
      },
      ...result.metrics,
      gpu: information,
      timings,
      total_seconds: (performance.now() - started) / 1000,
      cache_warnings: warnings,
      peak_memory_bytes: null,
      memory_scope:
        "Peak GPU/JS/WASM memory has not been measured; adapter limits are not usage telemetry",
      native_inference: false,
      quality_scope:
        "Experimental arbitrary-input pipeline; fixed-fixture approval does not certify full-song listening quality",
    },
  };
}

self.onmessage = async ({ data }) => {
  let result;
  try {
    const response = await manifestResponse();
    if (!response.ok) throw new Error("Model manifest is unavailable.");
    manifest = await response.json();
    if (manifest.version !== "rajesh-v2-browser-full-3")
      throw new Error(
        "This page and model manifest have incompatible versions. Refresh the page.",
      );
    precision = data.precision ?? "fp32";
    manifest = precisionManifest(manifest, precision);
    setManifest(manifest);
    if (data.type === "prepare") {
      for (const path of Object.keys(manifest.files)) await asset(path, report);
      const missing = await missingCachedAssets();
      if (missing.length)
        throw new Error(
          `Offline preparation is incomplete: ${missing.join(", ")}`,
        );
      result = {
        type: "prepared",
        message:
          "All current models and runtime assets have been verified and cached.",
      };
    } else if (data.type === "convert") {
      const conversion = convert(
        data.left,
        data.right,
        data.mode,
        data.profile ?? "auto",
      );
      data.left = null;
      data.right = null;
      const value = await conversion;
      result = { type: "complete", ...value };
    } else throw new Error("Unsupported worker operation.");
  } catch (error) {
    result = {
      type: "error",
      message: error.message || String(error),
      diagnostics: {
        lastStage,
        timings,
        messages,
        manifest_version: manifest?.version,
        cache_warnings: warnings,
      },
    };
  } finally {
    try {
      await close();
    } catch (error) {
      if (result.metrics) result.metrics.cleanup_warning = error.message;
      else (result.diagnostics ??= {}).cleanup_error = error.message;
    }
    device?.destroy();
    device = null;
  }
  if (result.type === "complete")
    postMessage(result, [result.mixWav, result.dryWav, result.rawWav]);
  else postMessage(result);
};
