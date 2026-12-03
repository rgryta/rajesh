import test from "node:test";
import assert from "node:assert/strict";
import {
  planChunks,
  assemble,
  decodePitch,
  finish,
  wavBytes,
  RATE,
  CHUNK,
} from "./public/dsp.js";

test("short, boundary, complete-song and maximum-length chunk plans cover each sample", () => {
  for (const length of [
    8 * RATE,
    CHUNK,
    CHUNK + 1,
    60 * RATE,
    181 * RATE,
    600 * RATE,
  ]) {
    const chunks = planChunks(length);
    assert.equal(chunks[0].emitStart, 0);
    assert.equal(chunks.at(-1).end, length);
    for (let i = 0; i < chunks.length; i++) {
      assert.ok(chunks[i].end - chunks[i].start >= 8 * RATE);
      assert.ok(chunks[i].end - chunks[i].start <= CHUNK);
      if (i) assert.ok(chunks[i].emitStart < chunks[i - 1].end);
    }
  }
  assert.throws(() => planChunks(7 * RATE));
  assert.throws(() => planChunks(601 * RATE));
});

test("overlap assembly preserves identity, final context, timing and endpoints", () => {
  for (const length of [8 * RATE, CHUNK, CHUNK + 1, 2 * CHUNK + 100]) {
    const chunks = planChunks(length),
      source = Float32Array.from(
        { length },
        (_, i) => 0.3 * Math.sin(i * 0.0123),
      );
    const parts = chunks.map(({ start, end }) => source.slice(start, end)),
      result = assemble(parts, chunks, length);
    let error = 0;
    for (let i = 0; i < length; i++)
      error = Math.max(error, Math.abs(source[i] - result[i]));
    assert.ok(error < 1e-7);
    assert.equal(result.length, length);
    assert.equal(result[0], source[0]);
    assert.equal(result.at(-1), source.at(-1));
  }
});

test("RMVPE threshold and frequency decoding include edge bins without octave adjustment", () => {
  const scores = new Float32Array(4 * 360);
  scores[0] = 1;
  scores[360 + 180] = 1;
  scores[720 + 359] = 1;
  scores[1080 + 180] = 0.02;
  const pitch = decodePitch(scores, 4);
  for (const [frame, bin] of [
    [0, 0],
    [1, 180],
    [2, 359],
  ])
    assert.ok(
      Math.abs(
        1200 *
          Math.log2(
            pitch[frame] / (10 * 2 ** ((1997.3794084376191 + 20 * bin) / 1200)),
          ),
      ) < 0.001,
    );
  assert.equal(pitch[3], 0);
  scores[1] = NaN;
  assert.throws(() => decodePitch(scores, 4));
});

test("gain-only finishing preserves phase, bounds levels and retains original backing", () => {
  const length = 8 * RATE,
    source = Float32Array.from(
      { length },
      (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE),
    ),
    converted = Float32Array.from(source, (x) => x / 2),
    backing = [
      Float32Array.from(
        { length },
        (_, i) => 0.05 * Math.sin((2 * Math.PI * 330 * i) / RATE),
      ),
      Float32Array.from(
        { length },
        (_, i) => 0.04 * Math.sin((2 * Math.PI * 440 * i) / RATE),
      ),
    ],
    voiced = new Uint8Array(801).fill(1);
  const result = finish(source, converted, backing, voiced);
  assert.equal(result.metrics.foreground_lift_db, 0);
  assert.ok(Math.abs(result.metrics.matching_db - 20 * Math.log10(2)) < 1e-6);
  assert.ok(result.metrics.output_peak <= 0.900001);
  let dryError = 0,
    mixError = 0;
  for (let i = 0; i < length; i++) {
    dryError = Math.max(dryError, Math.abs(result.dry[i] - converted[i]));
    for (let c = 0; c < 2; c++)
      mixError = Math.max(
        mixError,
        Math.abs(
          result.mix[c][i] -
            result.dry[i] -
            backing[c][i] * result.metrics.shared_backing_gain,
        ),
      );
  }
  assert.ok(dryError < 1e-7);
  assert.ok(mixError < 2e-7);
});

test("isolated vocals do not require a fictitious backing or foreground lift", () => {
  const length = 8 * RATE,
    source = Float32Array.from(
      { length },
      (_, i) => 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE),
    ),
    backing = [new Float32Array(length), new Float32Array(length)];
  const result = finish(
    source,
    source,
    backing,
    new Uint8Array(801).fill(1),
    true,
  );
  assert.equal(result.metrics.foreground_lift_db, 0);
  assert.equal(result.mix[0].length, length);
  assert.throws(
    () => finish(source, source, backing, new Uint8Array(801), true),
    /No clear lead-vocal/,
  );
});

test("WAV serialization is PCM24, sample-aligned and rejects non-finite data", () => {
  const bytes = wavBytes([
      Float32Array.of(-1, -0.5, 0, 0.5, 1),
      Float32Array.of(0, 0, 0, 0, 0),
    ]),
    view = new DataView(bytes);
  assert.equal(bytes.byteLength, 44 + 5 * 2 * 3);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint16(34, true), 24);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint32(40, true), 30);
  assert.throws(() => wavBytes([Float32Array.of(NaN)]));
  assert.throws(() => wavBytes([Float32Array.of(1), Float32Array.of(1, 2)]));
});
