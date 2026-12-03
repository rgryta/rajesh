import test from "node:test";
import assert from "node:assert/strict";
import {
  prepareModelInput,
  standaloneIspec,
} from "./public/vendor/demucs/processor.js";
import { separate } from "./public/separate.js";

const samples = 343980,
  bins = 2048,
  frames = 336;
test("Fourier input and reconstruction preserve synthetic stereo tones", () => {
  const left = Float32Array.from(
    { length: samples },
    (_, i) => 0.2 * Math.sin(i * 0.0123),
  );
  const right = Float32Array.from(
    { length: samples },
    (_, i) => 0.1 * Math.cos(i * 0.0234),
  );
  const input = prepareModelInput(left, right),
    stride = bins * frames;
  assert.equal(input.magSpec.length, 4 * stride);
  assert.deepEqual(input.waveform.subarray(0, samples), left);
  const result = standaloneIspec(
    {
      leftReal: input.magSpec.subarray(0, stride),
      leftImag: input.magSpec.subarray(stride, 2 * stride),
      rightReal: input.magSpec.subarray(2 * stride, 3 * stride),
      rightImag: input.magSpec.subarray(3 * stride),
    },
    samples,
  );
  let error = 0;
  for (let i = 4096; i < samples - 4096; i++)
    error = Math.max(
      error,
      Math.abs(left[i] - result.left[i]),
      Math.abs(right[i] - result.right[i]),
    );
  assert.ok(error < 1e-6, `Reconstruction error ${error}`);
});
test("shift and overlapping windows retain every original sample", async () => {
  const length = 44100 * 8 + 23;
  const left = Float32Array.from(
    { length },
    (_, i) => 0.2 * Math.sin(i * 0.0123) + 0.03,
  );
  const right = Float32Array.from(
    { length },
    (_, i) => 0.1 * Math.cos(i * 0.0234) - 0.02,
  );
  const originalLeft = left.slice(),
    originalRight = right.slice();
  const frequency = new Float32Array(16 * bins * frames);
  class Tensor {
    constructor(type, data, dims) {
      Object.assign(this, { type, data, dims });
    }
    dispose() {}
  }
  const session = {
    async run({ waveform }) {
      const data = new Float32Array(8 * samples);
      data.set(waveform.data, 6 * samples);
      return {
        time: {
          async getData() {
            return data;
          },
          dispose() {},
        },
        frequency: {
          async getData() {
            return frequency;
          },
          dispose() {},
        },
      };
    },
  };
  const result = await separate(left, right, session, { Tensor }, () => {});
  let residual = 0,
    error = 0;
  for (let i = 0; i < length; i++) {
    residual = Math.max(
      residual,
      Math.abs(result.backing[0][i]),
      Math.abs(result.backing[1][i]),
    );
    error = Math.max(
      error,
      Math.abs(result.source[i] - (originalLeft[i] + originalRight[i]) / 2),
    );
  }
  assert.ok(residual < 2e-6);
  assert.ok(error < 2e-6);
  assert.equal(result.source.length, length);
});
