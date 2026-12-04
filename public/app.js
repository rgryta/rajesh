import {
  asset,
  setManifest,
  MODEL_CACHE,
  manifestResponse as loadManifest,
} from "./assets.js";
import { errorText } from "./errors.js";
import { isolate } from "./isolation.js";
import { precisionManifest } from "./precision.js";

const $ = (id) => document.getElementById(id);
let manifest,
  registration,
  worker,
  busy = false,
  decoding = false,
  cancelled = false,
  installPrompt,
  errorReport,
  mixBlob,
  epoch = 0;
const urls = new Set();
function url(blob) {
  const value = URL.createObjectURL(blob);
  urls.add(value);
  return value;
}
function controls() {
  for (const id of ["file", "mode", "profile", "precision"])
    $(id).disabled = busy;
  $("convert").disabled = busy || !manifest || !$("file").files.length;
  $("offline").disabled = busy || !manifest || !registration;
  $("cancel").disabled = !busy;
  $("mp3").disabled = busy || !mixBlob;
  $("clear-file").disabled = busy;
  $("dropzone").classList.toggle("disabled", busy);
  $("empty-result").hidden = busy || Boolean(mixBlob) || !$("errors").hidden;
  $("work-panel").hidden = !busy;
  $("completed-heading").hidden = busy || !mixBlob;
}
function status(message) {
  $("status").textContent = message;
}
function progress(data) {
  status(data.message);
  const bar = $("progress");
  if (data.total > 0 && Number.isFinite(data.loaded))
    bar.value = (100 * data.loaded) / data.total;
  else if (data.totalSteps) bar.value = (100 * data.step) / data.totalSteps;
  else bar.removeAttribute("value");
}
function download(id, blob) {
  $(id).href = url(blob);
}
function stop() {
  worker?.terminate();
  worker = null;
  busy = false;
  controls();
}
function fail(error, diagnostics = {}) {
  errorReport = {
    message: errorText(error),
    diagnostics,
    userAgent: navigator.userAgent,
    secureContext: isSecureContext,
    crossOriginIsolated,
    version: manifest?.version,
    time: new Date().toISOString(),
  };
  $("errors").hidden = false;
  $("errors").open = true;
  $("error-text").textContent = JSON.stringify(errorReport, null, 2);
  status(`Stopped: ${errorReport.message}`);
  window.browserRun = { failed: true, ...errorReport };
  stop();
}
function clearResult() {
  for (const player of [$("before"), $("after")]) {
    player.pause();
    player.removeAttribute("src");
    player.load();
  }
  for (const value of urls) URL.revokeObjectURL(value);
  urls.clear();
  mixBlob = null;
  $("downloads").hidden = true;
  $("mp3-download").hidden = true;
  $("errors").hidden = true;
  $("metrics").textContent = "No conversion has run.";
  controls();
}

$("file").addEventListener("change", () => {
  clearResult();
  const file = $("file").files[0];
  $("selected").hidden = !file;
  $("filename").textContent = file?.name ?? "";
  $("filesize").textContent = file
    ? `${(file.size / 1024 ** 2).toFixed(1)} MB · Stays in this browser`
    : "";
  if (file) {
    $("before").src = url(file);
    status(`Selected ${file.name}. Audio is not uploaded.`);
  } else {
    status("Choose a song to start a new take.");
  }
  controls();
});
$("clear-file").onclick = () => {
  if (busy) return;
  $("file").value = "";
  $("file").dispatchEvent(new Event("change"));
};
for (const name of ["dragenter", "dragover"])
  $("dropzone").addEventListener(name, (event) => {
    event.preventDefault();
    if (!busy) $("dropzone").classList.add("drag-over");
  });
for (const name of ["dragleave", "drop"])
  $("dropzone").addEventListener(name, (event) => {
    event.preventDefault();
    $("dropzone").classList.remove("drag-over");
  });
$("dropzone").addEventListener("drop", (event) => {
  if (busy) return;
  if (event.dataTransfer.files.length !== 1) {
    status("Choose one song at a time.");
    return;
  }
  $("file").files = event.dataTransfer.files;
  $("file").dispatchEvent(new Event("change"));
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());
let activePlayer = null;
for (const player of [$("before"), $("after")]) {
  const other = player === $("before") ? $("after") : $("before");
  player.addEventListener("play", () => {
    activePlayer = player;
    other.pause();
    if (
      other.readyState &&
      Math.abs(other.currentTime - player.currentTime) > 0.04
    )
      other.currentTime = Math.min(
        player.currentTime,
        other.duration || player.currentTime,
      );
  });
  player.addEventListener("pause", () => {
    if (
      activePlayer === player &&
      other.paused &&
      other.readyState &&
      Math.abs(other.currentTime - player.currentTime) > 0.01
    )
      other.currentTime = Math.min(player.currentTime, other.duration);
  });
  player.addEventListener("seeking", () => {
    if (
      activePlayer === player &&
      other.readyState &&
      Math.abs(other.currentTime - player.currentTime) > 0.04
    )
      other.currentTime = Math.min(player.currentTime, other.duration);
  });
  player.addEventListener("timeupdate", () => {
    if (
      activePlayer === player &&
      !player.paused &&
      other.readyState &&
      Math.abs(other.currentTime - player.currentTime) > 0.1
    )
      other.currentTime = Math.min(player.currentTime, other.duration);
  });
}

async function duration(file) {
  const audio = new Audio(),
    source = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              "Audio metadata could not be decoded safely. Try MP3 or WAV.",
            ),
          ),
        15000,
      );
      audio.onloadedmetadata = () => {
        clearTimeout(timer);
        const seconds = audio.duration;
        if (!Number.isFinite(seconds) || seconds < 7.99 || seconds > 600.1)
          reject(
            new Error("Audio must have a known duration of 8–600 seconds."),
          );
        else resolve(seconds);
      };
      audio.onerror = () => {
        clearTimeout(timer);
        reject(
          new Error("This browser cannot decode the selected audio format."),
        );
      };
      audio.preload = "metadata";
      audio.src = source;
    });
  } finally {
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(source);
  }
}

function startWorker(type, payload = {}, transfers = []) {
  const own = new Worker("./worker.js?v=compact-1", { type: "module" });
  worker = own;
  own.onerror = (event) => {
    if (worker === own)
      fail(new Error(event.message || "Worker failed to load."));
  };
  own.onmessage = ({ data }) => {
    if (worker !== own) return;
    if (data.type === "progress") progress(data);
    else if (data.type === "error")
      fail(new Error(data.message), data.diagnostics);
    else if (data.type === "prepared") {
      $("offline-status").textContent =
        "Model/runtime cache is ready. This does not prevent later browser storage eviction.";
      status("Offline model preparation completed.");
      stop();
    } else if (data.type === "complete") {
      mixBlob = new Blob([data.mixWav], { type: "audio/wav" });
      const dry = new Blob([data.dryWav], { type: "audio/wav" }),
        raw = new Blob([data.rawWav], { type: "audio/wav" });
      download("mix-download", mixBlob);
      download("dry-download", dry);
      download("raw-download", raw);
      $("after").src = $("mix-download").href;
      download(
        "receipt-download",
        new Blob([JSON.stringify(data.metrics, null, 2)], {
          type: "application/json",
        }),
      );
      $("downloads").hidden = false;
      $("metrics").textContent = JSON.stringify(data.metrics, null, 2);
      $("progress").value = 100;
      status(
        `Completed ${data.metrics.duration_seconds.toFixed(2)} seconds in ${(data.metrics.total_seconds / 60).toFixed(1)} minutes. Download results before closing.`,
      );
      window.browserRun = {
        complete: true,
        metrics: data.metrics,
        mixBlob,
        dryBlob: dry,
        rawBlob: raw,
      };
      stop();
    }
  };
  own.postMessage(
    { type, precision: $("precision").value, ...payload },
    transfers,
  );
}

$("convert").onclick = async () => {
  if (busy) return;
  const file = $("file").files[0],
    mode = $("mode").value;
  if (!file) return;
  if (!file.size || file.size > 50 * 1024 ** 2) {
    fail(new Error("Choose a non-empty audio file no larger than 50 MB."));
    return;
  }
  const id = ++epoch;
  busy = true;
  cancelled = false;
  decoding = true;
  controls();
  $("errors").hidden = true;
  window.browserRun = { running: true };
  try {
    status("Checking audio duration locally…");
    await duration(file);
    if (cancelled || id !== epoch) return;
    status("Decoding audio locally…");
    const context = new OfflineAudioContext(2, 1, 44100),
      decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (cancelled || id !== epoch) return;
    if (
      decoded.sampleRate !== 44100 ||
      decoded.numberOfChannels > 2 ||
      decoded.length < 8 * 44100 ||
      decoded.length > 600 * 44100
    )
      throw new Error("Decoded audio must be mono/stereo and 8–600 seconds.");
    const left = new Float32Array(decoded.getChannelData(0)),
      right = new Float32Array(
        decoded.getChannelData(decoded.numberOfChannels === 1 ? 0 : 1),
      );
    decoding = false;
    startWorker("convert", { left, right, mode, profile: $("profile").value }, [
      left.buffer,
      right.buffer,
    ]);
  } catch (error) {
    if (!cancelled && id === epoch) fail(error);
  } finally {
    decoding = false;
    if (cancelled) {
      status("Cancelled. Existing completed downloads are unchanged.");
      stop();
    }
  }
};
$("cancel").onclick = () => {
  epoch++;
  cancelled = true;
  worker?.terminate();
  worker = null;
  if (decoding)
    status("Cancellation requested; waiting for the local decoder to finish.");
  else {
    status("Cancelled. Verified cached models are retained.");
    stop();
  }
  window.browserRun = { cancelled: true };
};
$("offline").onclick = async () => {
  if (busy) return;
  const id = ++epoch;
  busy = true;
  cancelled = false;
  controls();
  status("Checking local storage for offline preparation…");
  try {
    await navigator.storage?.persist?.();
    if (cancelled || id !== epoch) return;
    await navigator.serviceWorker.ready;
    if (cancelled || id !== epoch) return;
    startWorker("prepare");
  } catch (error) {
    if (id === epoch) fail(error);
  }
};
$("install").onclick = async () => {
  if (!installPrompt) return;
  await installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install").hidden = true;
};
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  $("install").hidden = false;
});
$("copy-error").onclick = async () => {
  try {
    await navigator.clipboard.writeText(JSON.stringify(errorReport, null, 2));
    status("Diagnostics copied locally.");
  } catch (error) {
    status(
      `Clipboard unavailable: ${error.message}. Use Download diagnostics.`,
    );
  }
};
$("save-error").onclick = () => {
  const anchor = document.createElement("a");
  anchor.href = url(
    new Blob([JSON.stringify(errorReport, null, 2)], {
      type: "application/json",
    }),
  );
  anchor.download = "rajesh-browser-error.json";
  anchor.click();
};

$("mp3").onclick = async () => {
  if (busy || !mixBlob) return;
  const id = ++epoch;
  busy = true;
  cancelled = false;
  controls();
  try {
    const wasm = await asset("vendor/ffmpeg/ffmpeg-core.wasm", (value) => {
      if (id === epoch) progress(value);
    });
    if (cancelled || id !== epoch) return;
    const wav = await mixBlob.arrayBuffer();
    if (cancelled || id !== epoch) return;
    const own = new Worker("./mp3-worker.js");
    worker = own;
    own.onerror = (event) => {
      if (worker === own)
        fail(new Error(event.message || "MP3 encoder failed."));
    };
    own.onmessage = ({ data }) => {
      if (worker !== own) return;
      if (data.type === "progress") status(data.message);
      else if (data.type === "error") fail(new Error(data.message));
      else if (data.type === "complete") {
        download("mp3-download", new Blob([data.mp3], { type: "audio/mpeg" }));
        $("mp3-download").hidden = false;
        if (window.browserRun?.metrics) {
          window.browserRun.metrics.mp3 = data.metrics;
          $("metrics").textContent = JSON.stringify(
            window.browserRun.metrics,
            null,
            2,
          );
          download(
            "receipt-download",
            new Blob([JSON.stringify(window.browserRun.metrics, null, 2)], {
              type: "application/json",
            }),
          );
        }
        status(
          "MP3 encoded and gapless timing/peak checked locally. WAV remains the lossless result.",
        );
        stop();
      }
    };
    own.postMessage({ wav, wasm: wasm.buffer }, [wav, wasm.buffer]);
  } catch (error) {
    if (!cancelled && id === epoch) fail(error);
  }
};

function inventory() {
  const selected = precisionManifest(manifest, $("precision").value);
  const size = Object.values(selected.files).reduce(
    (sum, entry) =>
      sum +
      (entry.parts
        ? entry.parts.reduce((n, part) => n + part.bytes, 0)
        : entry.bytes),
    0,
  );
  $("inventory").textContent =
    `First complete download: approximately ${(size / 1024 ** 3).toFixed(2)} GiB for ${$("precision").value === "q8" ? "Q8 / FP16 hybrid" : "FP32"}, including separation and MP3 runtime.`;
  return size;
}
$("precision").addEventListener("change", () => {
  try {
    inventory();
    $("offline-status").textContent =
      "Offline readiness for this precision has not been checked. Use Prepare offline before disconnecting.";
  } catch (error) {
    fail(error);
  }
});

async function initialize() {
  let manifestResponse;
  try {
    status("Preparing private on-device processing…");
    registration = await isolate();
    if (!registration) return;
    const response = await loadManifest();
    if (!response.ok) throw new Error("Model inventory is unavailable.");
    manifestResponse = response.clone();
    manifest = await response.json();
    setManifest(manifest);
    const size = inventory();
    status(
      `Ready. The first run downloads large model files (up to ${(size / 1024 ** 3).toFixed(2)} GiB).`,
    );
    controls();
  } catch (error) {
    fail(error);
    return;
  }
  try {
    await (
      await caches.open(MODEL_CACHE)
    ).put("./manifest.json", manifestResponse);
    $("offline-status").textContent =
      "Page installation is ready; model cache still needs offline preparation.";
    controls();
  } catch (error) {
    registration = null;
    controls();
    $("offline-status").textContent =
      `Offline installation unavailable: ${error.message}. Online local conversion can still run.`;
  }
}
initialize();
