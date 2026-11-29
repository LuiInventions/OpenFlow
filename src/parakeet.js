"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { downloadFile } = require("./model-download");
const { createHost } = require("./parakeet-host");
const { performance } = require("node:perf_hooks");
const { createHash } = require("node:crypto");
const { METHOD, REPEATS, CPU_REPEATS, MAX_BLOCKS, summarize } = require("./benchmark-statistics");
const { cpuTimes, cpuUsage, gpuTelemetry } = require("./benchmark-telemetry");
const gpu = require("./gpu");
const cpuInfo = os.cpus() || [];

const MODEL_ID = "parakeet-tdt-0.6b-v3";
const MODEL_REVISION = "ed5d745623472f97cfc2e6c2916ee248798fc5a8";
const HF_BASE = `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/${MODEL_REVISION}`;
const REQUIRED_FILES = [
  {
    "name": "tokens.txt",
    "expectedBytes": 93939,
    "sha256": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"
  },
  {
    "name": "joiner.int8.onnx",
    "expectedBytes": 6355277,
    "sha256": "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"
  },
  {
    "name": "decoder.int8.onnx",
    "expectedBytes": 11845274,
    "sha256": "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"
  },
  {
    "name": "encoder.int8.onnx",
    "expectedBytes": 652282294,
    "sha256": "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479"
  }
];
const LEGACY_FILE_BYTES = [93939, 6355277, 11845275, 652184281];
const TOTAL_EXPECTED_BYTES = REQUIRED_FILES.reduce((sum, file) => sum + file.expectedBytes, 0);

let recognizer = null;
let loadPromise = null;
let installPromise = null;
let downloadProgress = null;
let downloadController = null;
const progressListeners = new Set();
let engineState = "stopped";
let lastError = "";
let activeModelDir = "";
let device = "cpu";
let switching = false;
let activeTranscriptions = 0;
let generation = 0;
let benchmarkJob = null;
let foregroundCapture = false, foregroundBusy = false, foregroundEpoch = 0;

function updateBenchmarkActivity() {
  const busy = foregroundCapture || activeTranscriptions > 0;
  if (busy !== foregroundBusy) { foregroundBusy = busy; if (busy) foregroundEpoch++; }
  const job = benchmarkJob;
  if (!job) return Promise.resolve();
  job.paused = busy;
  if (job.host && (job.appliedHost !== job.host || job.appliedPause !== busy)) {
    job.appliedHost = job.host; job.appliedPause = busy;
    job.pauseTask = job.pauseTask.then(() => job.host.setBenchmarkPaused(busy));
    job.pauseTask.catch(error => {
      job.controller.abort(error);
      if (!job.shared) job.host.stop().catch(() => {});
    });
  }
  if (!busy) for (const wake of [...job.waiters]) wake();
  return job.pauseTask;
}

function setForegroundBusy(value) {
  foregroundCapture = Boolean(value);
  return updateBenchmarkActivity();
}

async function waitBenchmarkIdle(job) {
  for (;;) {
    while (foregroundBusy) {
      job.controller.signal.throwIfAborted();
      await new Promise((resolve,reject) => {
        const cleanup=()=>{job.waiters.delete(wake);job.controller.signal.removeEventListener("abort",abort);};
        const wake=()=>{cleanup();resolve();},abort=()=>{cleanup();reject(job.controller.signal.reason);};
        job.waiters.add(wake);job.controller.signal.addEventListener("abort",abort,{once:true});
        if (job.controller.signal.aborted) abort();
      });
    }
    const control=job.pauseTask;
    await control;
    job.controller.signal.throwIfAborted();
    if (!foregroundBusy && control === job.pauseTask) return;
  }
}

async function benchmarkSample(job, operation) {
  for (;;) {
    await waitBenchmarkIdle(job);
    const epoch=foregroundEpoch,start=performance.now();
    const result=await operation();
    job.controller.signal.throwIfAborted();
    // Preserve all completed samples. Only redo the active sample if a capture
    // overlapped its native timing; paused wall time can never lower the score.
    if (result?.interrupted || epoch !== foregroundEpoch || foregroundBusy) continue;
    return {...result,roundTripMs:performance.now()-start};
  }
}

function canBenchmark(target) {
  const gib=1024**3;
  const extra=target === "gpu" && device === "gpu" && recognizer ? .25 : target === "cpu" ? 1.5 : 3;
  const foreground = recognizer ? 0 : device === "gpu" ? 3 : 1;
  return os.freemem() > (extra + foreground) * gib;
}

function modelConfig(target, userDataPath) {
  const dir = target === "gpu" ? gpu.modelDir(userDataPath) : resolveModelDir(userDataPath);
  const suffix = target === "gpu" ? "" : ".int8";
  const threads = Math.max(1, Math.min(4, Math.floor(cpuInfo.length / 2) || 2));
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: Object.fromEntries(["encoder", "decoder", "joiner"].map(part => [part, path.join(dir, `${part}${suffix}.onnx`)])),
      tokens: path.join(dir, "tokens.txt"), numThreads: threads,
      provider: target === "gpu" ? "cuda" : "cpu", debug: 0, modelType: "nemo_transducer",
    },
  };
}

function speedIdentity(target, userDataPath) {
  const config = modelConfig(target, userDataPath);
  const files = target === "gpu" ? gpu.MODEL_FILES : REQUIRED_FILES;
  const dir = target === "gpu" ? gpu.modelDir(userDataPath) : resolveModelDir(userDataPath);
  const card = target === "gpu" ? gpu.status(userDataPath).device : undefined;
  return {
    model: target === "gpu" ? "parakeet-v3-fp32" : MODEL_REVISION,
    cpu: cpuInfo[0]?.model, cores: cpuInfo.length, arch: process.arch,
    threads: config.modelConfig.numThreads,
    gpu: target === "gpu" ? { uuid: card?.uuid, name: card?.name, driver: card?.driver, build: card?.build } : undefined,
    files: files.map(file => { const stat = fs.statSync(path.join(dir, file.name)); return [file.name, stat.size, stat.mtimeMs]; }),
    fixture: require("./benchmark-audio/manifest.json").revision,
    method: METHOD, runtime: require("../package.json").dependencies["sherpa-onnx-node"],
  };
}

async function cancelBenchmark() {
  const job = benchmarkJob;
  if (!job) return;
  job.controller.abort();
  if (job.host && !job.shared) await job.host.stop();
  else if (job.host) await job.host.setBenchmarkPaused(false);
  await job.promise?.catch(() => {});
}

function measureSpeed(target, userDataPath) {
  if (!["cpu", "gpu"].includes(target)) return Promise.reject(new Error("Invalid speech device"));
  if (benchmarkJob || switching || activeTranscriptions || installPromise || loadPromise) return Promise.reject(new Error("Speech engine is busy"));
  const job = { controller: new AbortController(), host: null, promise: null, device: target, shared: false, paused: foregroundBusy, pauseTask: Promise.resolve(), waiters: new Set(), completed: 0 };
  benchmarkJob = job;
  job.promise = (async () => {
    try {
      // Keep live dictation warm. GPU benchmarks reuse that allocation when GPU
      // dictation is selected, including on cards that cannot fit two models.
      const foreground=await startBackground(userDataPath);
      await waitBenchmarkIdle(job);
      job.controller.signal.throwIfAborted();
      if (target === "cpu" ? !isModelInstalled(userDataPath) : !gpu.status(userDataPath).available || !gpu.status(userDataPath).installed) throw new Error("Model is not installed");
      const card = gpu.status(userDataPath).device;
      job.shared = target === "gpu" && device === "gpu";
      job.host = job.shared ? foreground : createHost(modelConfig(target, userDataPath), target === "gpu" ? path.join(gpu.nativeDir(userDataPath, card.build), "sherpa-onnx.node") : undefined, card?.uuid || card?.index, {benchmarkOnly:true});
      await updateBenchmarkActivity();
      if (!job.shared) await job.host.ready();
      const fixtures = require("./benchmark-audio/manifest.json");
      // Decode and verify once, outside all timed work. Use one short CPU
      // warm-up; CUDA additionally warms each input shape before its pilots.
      const audios = fixtures.files.map(fixture => {
        const bytes = fs.readFileSync(path.join(__dirname, "benchmark-audio", fixture.name));
        if (createHash("sha256").update(bytes).digest("hex") !== fixture.sha256) throw new Error("Invalid speed-check audio");
        const audio = decodeWavPcm16(bytes);
        if (audio.sampleRate !== 16000 || audio.samples.length !== fixture.durationSeconds * 16000) throw new Error("Invalid speed-check duration");
        return { ...audio, durationSeconds: fixture.durationSeconds };
      });
      for (const audio of target === "cpu" ? audios.slice(0, 1) : audios) {
        job.controller.signal.throwIfAborted();
        await benchmarkSample(job,()=>job.host.warmup(audio.samples, audio.sampleRate));
      }
      for (const audio of audios) {
        audio.iterations = 1;
        if (target === "gpu") {
          job.controller.signal.throwIfAborted();
          const pilot = await benchmarkSample(job,()=>job.host.measure(audio.samples, audio.sampleRate));
          if (!Number.isFinite(pilot.elapsedMs) || pilot.elapsedMs <= 0) throw new Error("Invalid warm-up timing");
          // Fast GPU calls otherwise last only ~100 ms. Average native repeats
          // over ~2 seconds to reduce short scheduling/timing fluctuations.
          audio.iterations = Math.max(1, Math.min(32, Math.ceil(2000 / pilot.elapsedMs)));
        }
      }
      const blocks = [];
      const repeats = target === "cpu" ? CPU_REPEATS : REPEATS;
      for (let block = 0; block < MAX_BLOCKS; block++) {
        const beforeGpu = target === "gpu" ? await gpuTelemetry(card, job.controller.signal) : null;
        const beforeCpu = cpuTimes();
        const samples = [];
        for (let repeat = 0; repeat < repeats; repeat++) for (let i = 0; i < audios.length; i++) {
          job.controller.signal.throwIfAborted();
          // Rotate lengths; no duration is always measured first or last.
          const audio = audios[(i + repeat + block) % audios.length];
          const { elapsedMs, cpuMs, roundTripMs } = await benchmarkSample(job,()=>job.host.measure(audio.samples, audio.sampleRate, audio.iterations));
          if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) throw new Error("Invalid worker timing");
          samples.push({ durationSeconds: audio.durationSeconds, elapsedMs, cpuMs, iterations: audio.iterations, roundTripMs, speedX: audio.durationSeconds * 1000 / elapsedMs });
          job.completed++;
        }
        const afterCpu = cpuTimes();
        const afterGpu = target === "gpu" ? await gpuTelemetry(card, job.controller.signal) : null;
        job.controller.signal.throwIfAborted();
        blocks.push({ samples, telemetry: { recordedAt: new Date().toISOString(), cpuUsagePercent: cpuUsage(beforeCpu, afterCpu), gpuBefore: beforeGpu, gpuAfter: afterGpu } });
        const result = summarize(blocks, repeats);
        if (result.stable || blocks.length === MAX_BLOCKS) return result;
      }
    } finally {
      if (job.host && !job.shared) await job.host.stop();
      else if (job.host) await job.host.setBenchmarkPaused(false);
      if (benchmarkJob === job) benchmarkJob = null;
    }
  })();
  return job.promise;
}

function configureDevice(value) { if (!recognizer && !loadPromise) device = value === "gpu" ? "gpu" : "cpu"; }
async function switchDevice(next, userDataPath) {
  await cancelBenchmark();
  if (!["cpu", "gpu"].includes(next)) throw new Error("Invalid speech device.");
  if (switching || activeTranscriptions || installPromise) throw new Error("Please finish the current dictation or model download before switching devices.");
  if (next === device && engineState === "ready") return;
  if (next === "gpu" && (!gpu.status(userDataPath).available || !gpu.status(userDataPath).installed)) throw new Error("Install the compatible GPU components first.");
  switching = true;
  const previous = device;
  try {
    await stopBackground();
    device = next;
    await startBackground(userDataPath);
  } catch (error) {
    await stopBackground();
    device = previous;
    await startBackground(userDataPath).catch(() => {});
    throw error;
  } finally { switching = false; }
}

function dirHasModel(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  return [REQUIRED_FILES.map(file => file.expectedBytes), LEGACY_FILE_BYTES].some(expected =>
    REQUIRED_FILES.every((file, index) => {
      try { return fs.statSync(path.join(dir, file.name)).size === expected[index]; } catch { return false; }
    }));
}

function candidateModelDirs(userDataPath) {
  const dirs = [];
  if (userDataPath) {
    dirs.push(path.join(userDataPath, "models", MODEL_ID));
  }
  if (process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "OpenFlow", "models", MODEL_ID));
    dirs.push(path.join(process.env.LOCALAPPDATA, "openflow", "models", MODEL_ID));
  }
  if (process.env.APPDATA) {
    dirs.push(path.join(process.env.APPDATA, "openflow", "models", MODEL_ID));
    dirs.push(path.join(process.env.APPDATA, "OpenFlow", "models", MODEL_ID));
  }
  dirs.push(path.join(__dirname, "..", "vendor", MODEL_ID));
  return [...new Set(dirs)];
}

function mirrorModelHardlinks(sourceDir, targetDir) {
  if (!sourceDir || !targetDir) return;
  try {
    if (path.resolve(sourceDir).toLowerCase() === path.resolve(targetDir).toLowerCase()) return;
    if (dirHasModel(targetDir)) return;
    fs.mkdirSync(targetDir, { recursive: true });
    for (const file of REQUIRED_FILES) {
      const src = path.join(sourceDir, file.name);
      const dst = path.join(targetDir, file.name);
      if (fs.existsSync(dst)) {
        try {
          if (fs.statSync(dst).size === fs.statSync(src).size) continue;
          fs.unlinkSync(dst);
        } catch {}
      }
      try {
        fs.linkSync(src, dst);
      } catch {
        // Ignore if cross-device; sourceDir is already valid
      }
    }
  } catch {}
}

function resolveModelDir(userDataPath) {
  const candidates = candidateModelDirs(userDataPath);
  for (const dir of candidates) {
    if (dirHasModel(dir)) {
      return dir;
    }
  }
  if (process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, "OpenFlow", "models", MODEL_ID);
  }
  if (userDataPath) {
    return path.join(userDataPath, "models", MODEL_ID);
  }
  return path.join(__dirname, "..", "vendor", MODEL_ID);
}

function isModelInstalled(userDataPath) {
  return candidateModelDirs(userDataPath).some((dir) => dirHasModel(dir));
}

function ensureModelFiles(userDataPath, onProgress, options = {}) {
  if (typeof onProgress === "function") progressListeners.add(onProgress);
  if (downloadProgress && onProgress) onProgress(downloadProgress);
  if (!installPromise) {
    const dir = resolveModelDir(userDataPath);
    downloadController = new AbortController();
    const publish = value => {
      downloadProgress = value;
      for (const listener of progressListeners) { try { listener(value); } catch {} }
    };
    installPromise = (async () => {
      engineState = "installing";
      lastError = "";
      if (dirHasModel(dir)) {
        engineState = "stopped";
        publish({ downloadedBytes: TOTAL_EXPECTED_BYTES, totalBytes: TOTAL_EXPECTED_BYTES,
          downloadedMb: +(TOTAL_EXPECTED_BYTES / 1048576).toFixed(1), totalMb: +(TOTAL_EXPECTED_BYTES / 1048576).toFixed(1),
          percent: 100, phase: "complete", done: true });
        return dir;
      }
      fs.mkdirSync(dir, { recursive: true });
      const storedBytes = new Map(REQUIRED_FILES.map(file => {
        const full = path.join(dir, file.name);
        let stored = 0;
        try { if (fs.statSync(full).size === file.expectedBytes) stored = file.expectedBytes; } catch {}
        if (!stored) { try { stored = Math.min(file.expectedBytes, fs.statSync(full + ".part").size); } catch {} }
        return [file.name, stored];
      }));
      const report = (extra = 0, currentFile = "", phase = "downloading") => {
        if (currentFile) storedBytes.set(currentFile, extra);
        const current = Math.min(TOTAL_EXPECTED_BYTES, [...storedBytes.values()].reduce((sum, bytes) => sum + bytes, 0));
        publish({ downloadedBytes: current, totalBytes: TOTAL_EXPECTED_BYTES,
          downloadedMb: +(current / 1048576).toFixed(1), totalMb: +(TOTAL_EXPECTED_BYTES / 1048576).toFixed(1),
          percent: Math.floor(current / TOTAL_EXPECTED_BYTES * 100), currentFile, phase, done: false });
      };
      report();
      for (const file of REQUIRED_FILES) {
        const destination = path.join(dir, file.name);
        if (fs.existsSync(destination) && fs.statSync(destination).size === file.expectedBytes) {
          report(file.expectedBytes, file.name);
          continue;
        }
        await downloadFile({ ...options, url: `${HF_BASE}/${file.name}`, destination, expectedBytes: file.expectedBytes, expectedSha256: file.sha256,
          signal: downloadController.signal,
          onProgress: value => report(value.receivedBytes, file.name, value.phase) });
        report(file.expectedBytes, file.name);
      }
      if (!dirHasModel(dir)) throw new Error("The downloaded model is incomplete. Please retry in Settings.");
      if (process.env.LOCALAPPDATA) mirrorModelHardlinks(dir, path.join(process.env.LOCALAPPDATA, "OpenFlow", "models", MODEL_ID));
      if (userDataPath) mirrorModelHardlinks(dir, path.join(userDataPath, "models", MODEL_ID));
      engineState = "stopped";
      publish({ downloadedBytes: TOTAL_EXPECTED_BYTES, totalBytes: TOTAL_EXPECTED_BYTES,
        downloadedMb: +(TOTAL_EXPECTED_BYTES / 1048576).toFixed(1), totalMb: +(TOTAL_EXPECTED_BYTES / 1048576).toFixed(1),
        percent: 100, phase: "complete", done: true });
      return dir;
    })().catch(error => {
      lastError = error.message || "Model download failed. Please retry in Settings.";
      engineState = "error";
      publish({ ...(downloadProgress || {}), done: false, phase: "error", error: lastError });
      throw error;
    }).finally(() => { installPromise = null; downloadController = null; progressListeners.clear(); });
  }
  return installPromise;
}

function cancelDownload() { downloadController?.abort(new Error("Download paused. It can be resumed in Settings.")); }

function decodeWavPcm16(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length < 44) return { samples: new Float32Array(0), sampleRate: 16000 };
  const riff = bytes.toString("ascii", 0, 4);
  const wave = bytes.toString("ascii", 8, 12);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new Error("Invalid WAV audio format for Parakeet v3.");
  }
  let offset = 12;
  let sampleRate = 16000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = 44;
  let dataLength = bytes.length - 44;
  while (offset + 8 <= bytes.length) {
    const chunkId = bytes.toString("ascii", offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const bodyOffset = offset + 8;
    if (chunkId === "fmt " && bodyOffset + 16 <= bytes.length) {
      channels = Math.max(1, bytes.readUInt16LE(bodyOffset + 2));
      sampleRate = bytes.readUInt32LE(bodyOffset + 4) || 16000;
      bitsPerSample = bytes.readUInt16LE(bodyOffset + 14) || 16;
    } else if (chunkId === "data") {
      dataStart = bodyOffset;
      dataLength = Math.min(chunkSize, bytes.length - bodyOffset);
      break;
    }
    offset = bodyOffset + chunkSize + (chunkSize % 2);
  }
  if (bitsPerSample !== 16 || dataLength <= 0) {
    return { samples: new Float32Array(0), sampleRate };
  }
  const frameSize = channels * 2;
  const frameCount = Math.floor(dataLength / frameSize);
  const samples = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const pos = dataStart + i * frameSize;
    const pcm = bytes.readInt16LE(pos);
    samples[i] = pcm < 0 ? pcm / 32768 : pcm / 32767;
  }
  return { samples, sampleRate };
}

function startBackground(userDataPath) {
  if (process.env.OPENFLOW_SMOKE === "1") {
    engineState = "ready";
    return Promise.resolve(null);
  }
  if (loadPromise) return loadPromise;
  if (recognizer?.isRunning && !recognizer.isRunning()) { recognizer = null; engineState = "stopped"; }
  if (recognizer) {
    engineState = "ready";
    return Promise.resolve(recognizer);
  }

  loadPromise = Promise.resolve().then(async () => {
    const loadingGeneration = generation;
    let host;
    try {
      lastError = "";
      if (device === "cpu" && !isModelInstalled(userDataPath)) throw new Error("Download Parakeet v3 in Settings or use an API key.");
      if (device === "gpu" && !gpu.status(userDataPath).installed) throw new Error("Install GPU support in Settings first.");
      const modelDir = device === "gpu" ? gpu.modelDir(userDataPath) : resolveModelDir(userDataPath);
      activeModelDir = modelDir;
      engineState = "loading";
      const config = modelConfig(device, userDataPath);
      const gpuDevice = gpu.status(userDataPath).device;
      host = createHost(config, device === "gpu" ? path.join(gpu.nativeDir(userDataPath, gpuDevice.build), "sherpa-onnx.node") : undefined, gpuDevice?.uuid || gpuDevice?.index);
      recognizer = host;
      await host.ready();
      if (generation !== loadingGeneration) { await host.stop(); throw new Error("Speech engine load cancelled."); }
      engineState = "ready";
      return recognizer;
    } catch (error) {
      if (host) await host.stop();
      if (recognizer === host) recognizer = null;
      lastError = error instanceof Error ? error.message : String(error);
      engineState = "error";
      throw error;
    } finally {
      if (generation === loadingGeneration) loadPromise = null;
    }
  });

  return loadPromise;
}

async function stopBackground() {
  if (benchmarkJob?.shared && recognizer === benchmarkJob.host) return;
  generation += 1;
  const previous = recognizer;
  recognizer = null;
  loadPromise = null;
  engineState = "stopped";
  activeModelDir = "";
  if (previous) await previous.stop();
}

async function transcribeWav(wavBuffer, userDataPath) {
  if (switching) throw new Error("The speech model is switching devices. Please wait a moment.");
  activeTranscriptions += 1;
  try {
  await updateBenchmarkActivity().catch(() => {});
  const inst = await startBackground(userDataPath);
  if (!inst) return { text: "", language: "" };
  const { samples, sampleRate } = decodeWavPcm16(wavBuffer);
  if (!samples.length) return { text: "", language: "" };
  const result = await inst.transcribe(samples, sampleRate);
  const text = result && typeof result.text === "string" ? result.text.trim() : "";
  const language = result && typeof result.language === "string" ? result.language.replace(/^<\|?|\|?>$/g, "") : "";
  return { text, language };
  } finally { activeTranscriptions -= 1; updateBenchmarkActivity().catch(() => {}); }
}

function getStatus(userDataPath) {
  const dir = activeModelDir || resolveModelDir(userDataPath);
  return {
    model: MODEL_ID,
    totalBytes: device === "gpu" ? gpu.MODEL_FILES.reduce((sum, file) => sum + file.expectedBytes, 0) : TOTAL_EXPECTED_BYTES,
    installed: device === "gpu" ? gpu.status(userDataPath).installed : dirHasModel(dir),
    device,
    switching,
    state: engineState,
    error: lastError,
    progress: downloadProgress,
    downloading: Boolean(installPromise),
    benchmarking: benchmarkJob?.device || Boolean(benchmarkJob),
    benchmarkPaused: Boolean(benchmarkJob?.paused),
    benchmarkSamples: benchmarkJob?.completed || 0,
  };
}

module.exports = {
  MODEL_ID,
  MODEL_REVISION,
  MODEL_FILES: REQUIRED_FILES,
  TOTAL_EXPECTED_BYTES,
  resolveModelDir,
  dirHasModel,
  isModelInstalled,
  ensureModelFiles,
  cancelDownload,
  decodeWavPcm16,
  startBackground,
  stopBackground,
  transcribeWav,
  getStatus,
  switchDevice,
  configureDevice,
  measureSpeed,
  cancelBenchmark,
  speedIdentity,
  setForegroundBusy,
  canBenchmark,
};
