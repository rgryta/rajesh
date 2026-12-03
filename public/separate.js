import {
  prepareModelInput,
  standaloneIspec,
} from "./vendor/demucs/processor.js";

const SAMPLES = 343980,
  STRIDE = 257985,
  PREFIX = 22050 - 20952;
const weight = (i) => Math.fround(Math.min(i + 1, SAMPLES - i) / (SAMPLES / 2));

export async function separate(left, right, session, ort, report) {
  const length = left.length;
  if (right.length !== length) throw new Error("Stereo lengths differ.");
  let mean = 0;
  for (let i = 0; i < length; i++) {
    if (!Number.isFinite(left[i]) || !Number.isFinite(right[i]))
      throw new Error("Non-finite source audio.");
    mean += Math.fround((left[i] + right[i]) / 2);
  }
  mean /= length;
  let variance = 0;
  for (let i = 0; i < length; i++)
    variance += (Math.fround((left[i] + right[i]) / 2) - mean) ** 2;
  const std = Math.sqrt(variance / Math.max(1, length - 1));
  if (!(std > 1e-5)) throw new Error("The selected audio is silent.");
  const shiftedLength = length + PREFIX,
    outputs = [
      new Float32Array(shiftedLength),
      new Float32Array(shiftedLength),
    ];
  const inputChannels = [left, right];
  const total = Math.ceil(shiftedLength / STRIDE);
  for (
    let index = 0, first = 0;
    first < shiftedLength;
    first += STRIDE, index++
  ) {
    report({
      phase: "separation",
      message: `Local HTDemucs segment ${index + 1}/${total}`,
      completed: index,
      total,
    });
    const count = Math.min(SAMPLES, shiftedLength - first),
      padding = Math.floor((SAMPLES - count) / 2);
    const parts = [new Float32Array(SAMPLES), new Float32Array(SAMPLES)];
    for (let i = 0; i < SAMPLES; i++) {
      const position = first - padding + i - PREFIX;
      if (position >= 0 && position < length)
        for (let c = 0; c < 2; c++)
          parts[c][i] = (inputChannels[c][position] - mean) / std;
    }
    const prepared = prepareModelInput(parts[0], parts[1]);
    const waveform = new ort.Tensor("float32", prepared.waveform, [
      1,
      2,
      SAMPLES,
    ]);
    const spectrum = new ort.Tensor(
      "float32",
      prepared.magSpec,
      [1, 4, 2048, 336],
    );
    const output = await session.run({ waveform, spectrum });
    try {
      const time = await output.time.getData(),
        frequency = await output.frequency.getData(),
        stride = 2048 * 336,
        base = 3 * 4 * stride;
      const spec = {
        leftReal: frequency.subarray(base, base + stride),
        leftImag: frequency.subarray(base + stride, base + 2 * stride),
        rightReal: frequency.subarray(base + 2 * stride, base + 3 * stride),
        rightImag: frequency.subarray(base + 3 * stride, base + 4 * stride),
      };
      const residual = standaloneIspec(spec, SAMPLES);
      for (let i = 0; i < count; i++) {
        const at = i + padding,
          w = weight(i);
        for (let c = 0; c < 2; c++) {
          const value =
            time[(3 * 2 + c) * SAMPLES + at] +
            (c ? residual.right[at] : residual.left[at]);
          if (!Number.isFinite(value))
            throw new Error("Non-finite separated audio.");
          outputs[c][first + i] += Math.fround(value * w);
        }
      }
    } finally {
      waveform.dispose();
      spectrum.dispose();
      for (const tensor of Object.values(output)) tensor.dispose();
    }
  }
  let vocalEnergy = 0;
  for (let i = 0; i < length; i++) {
    const shifted = i + PREFIX,
      latest = Math.floor(shifted / STRIDE);
    let denominator = 0;
    for (let block = Math.max(0, latest - 1); block <= latest; block++) {
      const position = shifted - block * STRIDE;
      if (position >= 0 && position < SAMPLES)
        denominator = Math.fround(denominator + weight(position));
    }
    if (!(denominator > 0)) throw new Error("Uncovered separator sample.");
    const l = Math.fround(
      Math.fround(outputs[0][shifted] / denominator) * std + mean,
    );
    const r = Math.fround(
      Math.fround(outputs[1][shifted] / denominator) * std + mean,
    );
    left[i] -= l;
    right[i] -= r;
    const mono = Math.fround((l + r) / 2);
    outputs[0][shifted] = mono;
    vocalEnergy += mono ** 2;
  }
  if (Math.sqrt(vocalEnergy / length) < 0.002)
    throw new Error("No clear vocal was found.");
  return {
    source: outputs[0].subarray(PREFIX, PREFIX + length),
    backing: [left, right],
    metadata: {
      model: "htdemucs",
      shifts: 1,
      seed: 42,
      overlap: 0.25,
      backing: "original minus separated vocal",
      neural_backend: "WebGPU with explicit local WASM operator support",
    },
  };
}
