const MiB = 1024 ** 2;

export const PROFILES = {
  desktop: {
    id: "desktop",
    generator: "generate",
    noise: "seed/noise.f32",
    chunk_samples: 895230,
    minimum_context_samples: 352800,
    source_frames: 1748,
    state_shape: [1, 128, 2437],
    storage_limit: 1024 * MiB,
    buffer_limit: 1024 * MiB,
    separator_backend: "webgpu",
    vocoder_chunk_frames: 256,
  },
  low: {
    id: "low",
    generator: "generate-low",
    noise: "seed/noise-low.f32",
    chunk_samples: 176400,
    minimum_context_samples: 176400,
    source_frames: 344,
    state_shape: [1, 128, 1033],
    storage_limit: 128 * MiB,
    buffer_limit: 256 * MiB,
    separator_backend: "wasm",
    vocoder_chunk_frames: 128,
  },
};

export function chooseProfile(requested, limits) {
  if (!["auto", "desktop", "low"].includes(requested))
    throw new Error("Invalid processing profile.");
  const fits = (p) =>
    limits.maxStorageBufferBindingSize >= p.storage_limit &&
    limits.maxBufferSize >= p.buffer_limit;
  const profile =
    requested === "auto"
      ? fits(PROFILES.desktop)
        ? PROFILES.desktop
        : PROFILES.low
      : PROFILES[requested];
  if (!fits(profile))
    throw new Error(
      "This device cannot meet the selected profile’s GPU limits. Lower-buffer mode requires 128 MiB storage bindings and 256 MiB buffers.",
    );
  return profile;
}
