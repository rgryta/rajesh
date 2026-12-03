export const RATE = 44100;
export const CHUNK = 895230;
export const OVERLAP = 8192;

export function planChunks(length, chunk = CHUNK, minimumContext = RATE * 8) {
  if (!Number.isInteger(length) || length < RATE * 8 || length > RATE * 600)
    throw new Error("Audio must be 8–600 seconds.");
  if (
    !Number.isInteger(chunk) ||
    !Number.isInteger(minimumContext) ||
    chunk <= OVERLAP ||
    minimumContext <= 0 ||
    minimumContext > chunk
  )
    throw new Error("Invalid chunk profile.");
  const chunks = [];
  for (let first = 0; ; first += chunk - OVERLAP) {
    const end = Math.min(length, first + chunk);
    const start = Math.max(0, Math.min(first, end - minimumContext));
    chunks.push({ start, end, emitStart: first, offset: first - start });
    if (end === length) break;
  }
  return chunks;
}

export function decodePitch(scores, frames) {
  if (scores.length !== frames * 360)
    throw new Error("Invalid RMVPE output shape.");
  const f0 = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    const row = t * 360;
    let center = 0,
      maximum = -Infinity;
    for (let k = 0; k < 360; k++) {
      const value = scores[row + k];
      if (!Number.isFinite(value))
        throw new Error("Non-finite pitch salience.");
      if (value > maximum) {
        maximum = value;
        center = k;
      }
    }
    if (maximum <= 0.03) continue;
    let numerator = 0,
      denominator = 0;
    for (let k = Math.max(0, center - 4); k <= Math.min(359, center + 4); k++) {
      const weight = scores[row + k];
      numerator += weight * (20 * k + 1997.3794084376191);
      denominator += weight;
    }
    if (denominator > 0) f0[t] = 10 * 2 ** (numerator / denominator / 1200);
  }
  return f0;
}

export function assemble(parts, chunks, length) {
  if (parts.length !== chunks.length)
    throw new Error("Missing generated chunks.");
  const output = new Float32Array(length),
    weights = new Float32Array(length);
  for (let index = 0; index < chunks.length; index++) {
    const { emitStart, end, offset } = chunks[index];
    const previousEnd = index ? chunks[index - 1].end : emitStart;
    const nextStart =
      index + 1 < chunks.length ? chunks[index + 1].emitStart : end;
    const fadeIn = previousEnd - emitStart,
      fadeOut = end - nextStart;
    const part = parts[index];
    if (part.length < end - emitStart + offset)
      throw new Error("Truncated converted chunk.");
    for (let i = emitStart; i < end; i++) {
      const value = part[i - emitStart + offset];
      if (!Number.isFinite(value))
        throw new Error("Non-finite converted audio.");
      let gain = 1;
      if (fadeIn > 0 && i < previousEnd)
        gain *= (i - emitStart + 1) / (fadeIn + 1);
      if (fadeOut > 0 && i >= nextStart) gain *= (end - i) / (fadeOut + 1);
      output[i] += value * gain;
      weights[i] += gain;
    }
  }
  for (let i = 0; i < length; i++) {
    if (!(weights[i] > 0)) throw new Error("Uncovered sample at a chunk join.");
    output[i] /= weights[i];
  }
  return output;
}

function percentile(values, fraction) {
  if (!values.length) throw new Error("No clear lead-vocal passage was found.");
  const sorted = Array.from(values).sort((a, b) => a - b),
    index = (sorted.length - 1) * fraction;
  const low = Math.floor(index),
    high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
}

function interpolate(times, values, time) {
  if (time <= times[0]) return values[0];
  if (time >= times.at(-1)) return values.at(-1);
  let low = 0,
    high = times.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >>> 1;
    if (times[mid] <= time) low = mid;
    else high = mid;
  }
  return (
    values[low] +
    ((values[high] - values[low]) * (time - times[low])) /
      (times[high] - times[low])
  );
}

function rmsSeries(channels, centers) {
  const length = channels[0].length,
    hop = 2205,
    integral = new Float64Array(Math.ceil(length / hop) + 1);
  let total = 0;
  for (let block = 0; block * hop < length; block++) {
    for (let i = block * hop; i < Math.min(length, (block + 1) * hop); i++) {
      for (const channel of channels)
        total += channel[i] ** 2 / channels.length;
    }
    integral[block + 1] = total;
  }
  return centers.map((t) => {
    const left = Math.max(0, Math.round((t - 0.2) * RATE)),
      right = Math.min(length, Math.round((t + 0.2) * RATE));
    if (left % hop || right % hop)
      throw new Error("RMS centers must lie on the 50 ms grid.");
    return Math.sqrt(
      Math.max(0, integral[right / hop] - integral[left / hop]) /
        Math.max(1, right - left),
    );
  });
}

function smooth(values) {
  const sigma = 0.5 / 0.05,
    radius = Math.round(4 * sigma);
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) =>
    Math.exp(-0.5 * ((i - radius) / sigma) ** 2),
  );
  const sum = kernel.reduce((a, b) => a + b, 0);
  return values.map((_, index) =>
    kernel.reduce((total, weight, k) => {
      let position = (index + k - radius) % (2 * values.length);
      if (position < 0) position += 2 * values.length;
      if (position >= values.length)
        position = 2 * values.length - position - 1;
      return total + (values[position] * weight) / sum;
    }, 0),
  );
}

export function finish(source, converted, backing, voiced, solo = false) {
  const length = source.length;
  if (converted.length !== length || backing.some((x) => x.length !== length))
    throw new Error("Mix length mismatch.");
  const centers = [];
  for (let i = 0; 0.2 + i * 0.05 < length / RATE - 0.2; i++)
    centers.push(0.2 + i * 0.05);
  const originalRms = rmsSeries([source], centers),
    convertedRms = rmsSeries([converted], centers),
    backingRms = rmsSeries(backing, centers);
  const floor = Math.max(0.01, percentile(originalRms, 0.75) * 0.1);
  const integral = new Float64Array(voiced.length + 1);
  for (let i = 0; i < voiced.length; i++)
    integral[i + 1] = integral[i] + voiced[i];
  const active = [];
  for (let i = 0; i < centers.length; i++) {
    const first = Math.max(0, Math.ceil((centers[i] - 0.2) * 100)),
      last = Math.min(voiced.length, Math.ceil((centers[i] + 0.2) * 100));
    if (
      (integral[last] - integral[first]) / Math.max(1, last - first) >= 0.5 &&
      originalRms[i] > floor &&
      convertedRms[i] > 1e-4 &&
      (solo || backingRms[i] > 0.005)
    )
      active.push(i);
  }
  if (
    active.length < Math.max(5, Math.min(100, Math.trunc(centers.length * 0.1)))
  )
    throw new Error(
      "No clear lead-vocal passage was found. Try an isolated vocal stem.",
    );
  const matchingDb = percentile(
    active.map((i) => 20 * Math.log10(originalRms[i] / convertedRms[i])),
    0.5,
  );
  const matching = 10 ** (matchingDb / 20);
  let peak = 0;
  for (const value of converted) peak = Math.max(peak, Math.abs(value));
  const master = Math.min(0.5, 0.8 / Math.max(peak * matching, 1e-8));
  const desired = active.map(
    (i) => 20 * Math.log10(originalRms[i] / (convertedRms[i] * matching)),
  );
  const middle = percentile(desired, 0.5),
    activeTimes = active.map((i) => centers[i]);
  const offsets = desired.map((value) =>
    Math.max(-3, Math.min(3, value - middle)),
  );
  const rider = smooth(
    centers.map((t) => interpolate(activeTimes, offsets, t)),
  );
  const dry = new Float32Array(length);
  for (let i = 0; i < length; i++)
    dry[i] =
      converted[i] *
      matching *
      master *
      10 ** (interpolate(centers, rider, i / RATE) / 20);
  const leveledRms = rmsSeries([dry], centers);
  const measured = solo
    ? null
    : percentile(
        active.map(
          (i) => 20 * Math.log10(leveledRms[i] / (backingRms[i] * master)),
        ),
        0.5,
      );
  const liftDb = solo ? 0 : Math.max(0, Math.min(6, -1.5 - measured));
  const lift = 10 ** (liftDb / 20);
  const mix = [new Float32Array(length), new Float32Array(length)];
  peak = 0;
  for (let i = 0; i < length; i++) {
    dry[i] *= lift;
    peak = Math.max(peak, Math.abs(dry[i]));
    for (let c = 0; c < 2; c++) {
      mix[c][i] = backing[c][i] * master + dry[i];
      peak = Math.max(peak, Math.abs(mix[c][i]));
    }
  }
  const common = Math.min(1, 0.9 / Math.max(peak, 1e-8));
  for (let i = 0; i < length; i++) {
    dry[i] *= common;
    for (const channel of mix) channel[i] *= common;
  }
  return {
    dry,
    mix,
    metrics: {
      matching_db: matchingDb,
      rider_limit_db: 3,
      rider_smoothing_seconds: 0.5,
      foreground_lift_db: liftDb,
      shared_backing_gain: master * common,
      output_peak: peak * common,
      denoising: false,
      pitch_shift: 0,
    },
  };
}

export function wavBytes(channels, rate = RATE) {
  const length = channels[0].length,
    count = channels.length;
  if (![1, 2].includes(count) || channels.some((x) => x.length !== length))
    throw new Error("Invalid WAV channels.");
  const buffer = new ArrayBuffer(44 + length * count * 3),
    view = new DataView(buffer);
  const string = (offset, value) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(offset + i, value.charCodeAt(i));
  };
  string(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  string(8, "WAVE");
  string(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * count * 3, true);
  view.setUint16(32, count * 3, true);
  view.setUint16(34, 24, true);
  string(36, "data");
  view.setUint32(40, length * count * 3, true);
  let at = 44;
  for (let i = 0; i < length; i++)
    for (const channel of channels) {
      const value = channel[i];
      if (!Number.isFinite(value)) throw new Error("Non-finite WAV audio.");
      const integer = Math.max(
        -8388608,
        Math.min(8388607, Math.round(value * 8388608)),
      );
      view.setUint8(at++, integer & 255);
      view.setUint8(at++, (integer >> 8) & 255);
      view.setUint8(at++, (integer >> 16) & 255);
    }
  return buffer;
}
