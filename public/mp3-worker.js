importScripts("./vendor/ffmpeg/ffmpeg-core.js");

self.onmessage = async ({ data }) => {
  const logs = [];
  try {
    const view = new DataView(data.wav);
    if (
      view.getUint32(0, false) !== 0x52494646 ||
      view.getUint32(8, false) !== 0x57415645 ||
      view.getUint16(20, true) !== 1 ||
      view.getUint16(34, true) !== 24 ||
      view.getUint32(24, true) !== 44100
    )
      throw new Error("MP3 input must be the generated 24-bit / 44.1 kHz WAV.");
    const channels = view.getUint16(22, true),
      frames = view.getUint32(40, true) / (channels * 3);
    if (
      ![1, 2].includes(channels) ||
      !Number.isInteger(frames) ||
      data.wav.byteLength !== 44 + frames * channels * 3
    )
      throw new Error("Invalid MP3 input size.");
    postMessage({
      type: "progress",
      message: "Loading local FFmpeg WebAssembly MP3 encoder…",
    });
    const core = await createFFmpegCore({
      wasmBinary: new Uint8Array(data.wasm),
    });
    core.setLogger(({ message }) => {
      logs.push(message);
      if (logs.length > 240) logs.shift();
    });
    core.FS.writeFile("input.wav", new Uint8Array(data.wav));
    let gain = 1,
      peakDb = -Infinity,
      decodedFrames;
    for (let attempt = 0; attempt < 3; attempt++) {
      postMessage({
        type: "progress",
        message: `Encoding MP3 locally${attempt ? " with extra gain-only headroom" : ""}…`,
      });
      core.reset();
      const args = [
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        "input.wav",
        "-map",
        "0:a:0",
      ];
      if (gain < 1) args.push("-af", `volume=${gain}`);
      args.push(
        "-c:a",
        "libmp3lame",
        "-q:a",
        "2",
        "-metadata",
        "title=Rajesh V2 browser conversion",
        "output.mp3",
      );
      if (core.exec(...args) !== 0)
        throw new Error(`MP3 encoding failed: ${logs.slice(-8).join("\n")}`);
      logs.length = 0;
      core.reset();
      postMessage({
        type: "progress",
        message: "Checking decoded MP3 timing and peak headroom locally…",
      });
      if (
        core.exec(
          "-hide_banner",
          "-nostdin",
          "-v",
          "info",
          "-i",
          "output.mp3",
          "-af",
          "astats=metadata=0:reset=0",
          "-f",
          "null",
          "-",
        ) !== 0
      )
        throw new Error(
          `MP3 verification failed: ${logs.slice(-8).join("\n")}`,
        );
      const text = logs.join("\n"),
        peaks = Array.from(
          text.matchAll(/Peak level dB:\s*(-?inf|-?[\d.]+)/gi),
          (m) => Number(m[1].toLowerCase() === "-inf" ? -Infinity : m[1]),
        );
      const counts = Array.from(
        text.matchAll(/Number of samples:\s*(\d+)/g),
        (m) => Number(m[1]),
      );
      if (!peaks.length || !counts.length)
        throw new Error(
          "MP3 decoder did not provide timing/headroom statistics.",
        );
      peakDb = Math.max(...peaks);
      decodedFrames = counts.at(-1);
      if (decodedFrames !== frames)
        throw new Error(
          `MP3 gapless timing mismatch: ${decodedFrames} decoded frames, expected ${frames}. WAV is still available.`,
        );
      if (peakDb < 0) break;
      if (attempt === 2)
        throw new Error(
          "MP3 decoder peak remains too high. Use the lossless WAV.",
        );
      gain *= 0.95 / 10 ** (peakDb / 20);
    }
    const mp3 = core.FS.readFile("output.mp3");
    core.FS.unlink("input.wav");
    core.FS.unlink("output.mp3");
    const copy = new Uint8Array(mp3);
    postMessage(
      {
        type: "complete",
        mp3: copy.buffer,
        metrics: {
          encoder: "FFmpeg WebAssembly / libmp3lame q2",
          backend: "local WASM CPU",
          decoded_frames: decodedFrames,
          input_frames: frames,
          decoded_peak_dbfs: peakDb,
          additional_gain_db: 20 * Math.log10(gain),
          native_encoding: false,
        },
      },
      [copy.buffer],
    );
  } catch (error) {
    postMessage({
      type: "error",
      message: error.message || String(error),
      logs: logs.slice(-12),
    });
  }
};
