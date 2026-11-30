"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { downloadFile } = require("./model-download");
const { createHost } = require("./parakeet-host");
const { performance } = require("node:perf_hooks");
const { createHash } = require("node:crypto");
const { METHOD, REPEATS, CPU_REPEATS, MAX_BLOCKS, median, summarize } = require("./benchmark-statistics");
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

function stopBenchmarkHost(job) {
  const host = job.host;
  job.host = null;
  job.warmed = false;
  if (host && host !== recognizer) job.stopping = host.stop();
  return job.stopping;
}

function yieldBenchmarkWorker(job) {
  // Keep the selected CUDA model resident for dictation. The worker yields
  // after its current inference and discards the interrupted batch.
  if (job.host && job.host === recognizer) return job.host.pauseMeasurement();
  return stopBenchmarkHost(job);
}

function reportBenchmarkProgress(job, phase, remainingMs = null) {
  job.progress = { device: job.device, phase, remainingMs, updatedAt: Date.now() };
  try { job.onProgress?.(job.progress); } catch {}
}

function pauseBenchmark() {
  const job = benchmarkJob;
  if (!job || job.cancelled) return;
  if (!job.pause) {
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    job.pauses++;
    job.controller.abort();
    const stopped = Promise.allSettled([yieldBenchmarkWorker(job), job.active]);
    job.pause = { gate, resume, stopped };
    reportBenchmarkProgress(job, "paused");
  }
  job.pause.resumeRequested = false;
  return job.pause.stopped;
}

function resumeBenchmark() {
  const job = benchmarkJob;
  if (!job?.pause || job.cancelled) return;
  const pause = job.pause;
  pause.resumeRequested = true;
  pause.stopped.then(async () => {
    // A short or silent recording can finish while its model is still loading.
    // Keep that CPU/GPU initialization outside the timed work.
    await loadPromise?.catch(() => {});
    if (job.pause !== pause || !pause.resumeRequested || job.cancelled) return;
    job.warmed = false;
    job.pause = null;
    job.controller = new AbortController();
    reportBenchmarkProgress(job, "preparing");
    pause.resume();
  });
}

async function cancelBenchmark() {
  const job = benchmarkJob;
  if (!job) return;
  job.cancelled = true;
  job.controller.abort();
  job.pause?.resume();
  await Promise.allSettled([yieldBenchmarkWorker(job), job.pause?.stopped, job.promise]);
}

async function benchmarkStep(job, operation) {
  for (;;) {
    if (job.cancelled) job.controller.signal.throwIfAborted();
    if (job.pause) { await job.pause.gate; continue; }
    const signal = job.controller.signal;
    job.active = operation(signal);
    try {
      const value = await job.active;
      signal.throwIfAborted();
      return value;
    } catch (error) {
      if (!signal.aborted || job.cancelled) throw error;
    } finally {
      job.active = null;
    }
  }
}

function measureSpeed(target, userDataPath, onProgress) {
  if (!["cpu", "gpu"].includes(target)) return Promise.reject(new Error("Invalid speech device"));
  if (benchmarkJob || switching || activeTranscriptions || installPromise || loadPromise) return Promise.reject(new Error("Speech engine is busy"));
  const job = { controller: new AbortController(), host: null, promise: null, device: target, pauses: 0, onProgress };
  benchmarkJob = job;
  job.promise = (async () => {
    try {
      reportBenchmarkProgress(job, "preparing");
      if (target === "cpu" ? !isModelInstalled(userDataPath) : !gpu.status(userDataPath).available || !gpu.status(userDataPath).installed) throw new Error("Model is not installed");
      const card = gpu.status(userDataPath).device;
      const fixtures = require("./benchmark-audio/manifest.json");
      // Keep the verified input and all completed samples across pauses.
      const audios = fixtures.files.map(fixture => {
        const bytes = fs.readFileSync(path.join(__dirname, "benchmark-audio", fixture.name));
        if (createHash("sha256").update(bytes).digest("hex") !== fixture.sha256) throw new Error("Invalid speed-check audio");
        const audio = decodeWavPcm16(bytes);
        if (audio.sampleRate !== 16000 || audio.samples.length !== fixture.durationSeconds * 16000) throw new Error("Invalid speed-check duration");
        return { ...audio, durationSeconds: fixture.durationSeconds, iterations: 1 };
      });
      const repeats = target === "cpu" ? CPU_REPEATS : REPEATS;
      const requiredSamples = 2 * repeats * audios.length;
      let probesCompleted = 0;
      const probeTimes = [];
      const timings = new Map(audios.map(audio => [audio.durationSeconds, { completed: 0, recent: [] }]));
      function reportRemaining() {
        if (job.pause || job.cancelled) return;
        const probeMs = probeTimes.length ? median(probeTimes) : 0;
        let remainingMs = (MAX_BLOCKS * 2 - probesCompleted) * probeMs;
        let blockMs = 2 * probeMs;
        let completedSamples = 0;
        for (const { completed, recent } of timings.values()) {
          if (!recent.length) {
            reportBenchmarkProgress(job, "measuring");
            return;
          }
          const sampleMs = median(recent);
          remainingMs += (MAX_BLOCKS * repeats - completed) * sampleMs;
          blockMs += repeats * sampleMs;
          completedSamples += completed;
        }
        // Budget for the optional verification block upfront. On fast devices
        // reserve up to a minute and taper the margin as work is completed.
        const pendingFraction = Math.max(0, requiredSamples - completedSamples) / (requiredSamples - audios.length);
        remainingMs += Math.max(0, 60_000 - blockMs) * pendingFraction;
        reportBenchmarkProgress(job, "measuring", remainingMs);
      }
      async function readGpuTelemetry() {
        const { value, durationMs } = await benchmarkStep(job, async signal => {
          const start = performance.now();
          const value = await gpuTelemetry(card, signal);
          return { value, durationMs: performance.now() - start };
        });
        probesCompleted++;
        probeTimes.push(durationMs);
        reportRemaining();
        return value;
      }

      let pilotsCompleted = 0;
      async function prepareHost(signal) {
        if (!job.host) {
          if (target === "gpu" && device === "gpu") {
            // Share one CUDA allocation with the selected dictation engine,
            // including on GPUs that cannot hold two copies of the model.
            const host = await startBackground(userDataPath);
            signal.throwIfAborted();
            job.host = host;
          } else {
            job.host = createHost(modelConfig(target, userDataPath), target === "gpu" ? path.join(gpu.nativeDir(userDataPath, card.build), "sherpa-onnx.node") : undefined, card?.uuid || card?.index);
            await job.host.ready();
          }
        }
        const host = job.host;
        if (job.warmed) return host;
        for (const audio of target === "cpu" ? audios.slice(0, 1) : audios) {
          signal.throwIfAborted();
          await host.transcribe(audio.samples, audio.sampleRate, true);
        }
        // Restore the CUDA warm-up after foreground work or a worker restart.
        // Preserve the original adaptive window and exclude these calls.
        for (const audio of audios.slice(0, pilotsCompleted)) {
          signal.throwIfAborted();
          await host.measure(audio.samples, audio.sampleRate);
        }
        signal.throwIfAborted();
        job.warmed = true;
        if (target === "cpu" || pilotsCompleted === audios.length) reportRemaining();
        return host;
      }

      await benchmarkStep(job, prepareHost);
      if (target === "gpu") for (const audio of audios) {
        const pilot = await benchmarkStep(job, async signal => {
          const host = await prepareHost(signal);
          signal.throwIfAborted();
          return host.measure(audio.samples, audio.sampleRate);
        });
        if (!Number.isFinite(pilot.elapsedMs) || pilot.elapsedMs <= 0) throw new Error("Invalid warm-up timing");
        // Fast GPU calls otherwise last only ~100 ms. Average native repeats
        // over ~2 seconds to reduce short scheduling/timing fluctuations.
        audio.iterations = Math.max(1, Math.min(32, Math.ceil(2000 / pilot.elapsedMs)));
        pilotsCompleted++;
      }
      const blocks = [];
      for (let block = 0; block < MAX_BLOCKS; block++) {
        const pauses = job.pauses;
        const beforeGpu = target === "gpu" ? await readGpuTelemetry() : null;
        const beforeCpu = cpuTimes();
        const samples = [];
        for (let repeat = 0; repeat < repeats; repeat++) for (let i = 0; i < audios.length; i++) {
          // Rotate lengths; no duration is always measured first or last.
          const audio = audios[(i + repeat + block) % audios.length];
          const sample = await benchmarkStep(job, async signal => {
            const host = await prepareHost(signal);
            signal.throwIfAborted();
            const start = performance.now();
            const { elapsedMs, cpuMs } = await host.measure(audio.samples, audio.sampleRate, audio.iterations);
            const roundTripMs = performance.now() - start;
            if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) throw new Error("Invalid worker timing");
            return { durationSeconds: audio.durationSeconds, elapsedMs, cpuMs, iterations: audio.iterations, roundTripMs, speedX: audio.durationSeconds * 1000 / elapsedMs };
          });
          samples.push(sample);
          const timing = timings.get(sample.durationSeconds);
          timing.completed++;
          timing.recent.push(sample.roundTripMs);
          if (timing.recent.length > 3) timing.recent.shift();
          reportRemaining();
        }
        const afterCpu = cpuTimes();
        const afterGpu = target === "gpu" ? await readGpuTelemetry() : null;
        // Whole-block telemetry would include dictation during a pause.
        const uninterrupted = pauses === job.pauses;
        blocks.push({ samples, telemetry: {
          recordedAt: new Date().toISOString(),
          cpuUsagePercent: uninterrupted ? cpuUsage(beforeCpu, afterCpu) : null,
          gpuBefore: uninterrupted ? beforeGpu : null,
          gpuAfter: uninterrupted ? afterGpu : null,
        } });
        const result = summarize(blocks, repeats);
        if (result.stable || blocks.length === MAX_BLOCKS) {
          reportBenchmarkProgress(job, "measuring", 0);
          return result;
        }
      }
    } finally {
      await stopBenchmarkHost(job);
      if (benchmarkJob === job) benchmarkJob = null;
    }
  })();
  return job.promise;
}

function configureDevice(value) { if (!recognizer && !loadPromise) device = value === "gpu" ? "gpu" : "cpu"; }
async function switchDevice(next, userDataPath, shouldLoad = () => true) {
  await pauseBenchmark();
  if (!shouldLoad()) return false;
  if (!["cpu", "gpu"].includes(next)) throw new Error("Invalid speech device.");
  if (switching || activeTranscriptions || installPromise) throw new Error("Please finish the current dictation or model download before switching devices.");
  if (next === device && engineState === "ready") return;
  if (next === "gpu" && (!gpu.status(userDataPath).available || !gpu.status(userDataPath).installed)) throw new Error("Install the compatible GPU components first.");
  switching = true;
  const previous = device;
  try {
    await stopBackground();
    if (!shouldLoad()) return false;
    device = next;
    await startBackground(userDataPath);
    if (shouldLoad()) return true;
    await stopBackground();
    device = previous;
    return false;
  } catch (error) {
    await stopBackground();
    device = previous;
    if (!shouldLoad()) return false;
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

  const loadingGeneration = generation;
  loadPromise = Promise.resolve().then(async () => {
    let host;
    try {
      if (generation !== loadingGeneration) throw new Error("Speech engine load cancelled.");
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
      if (generation === loadingGeneration) {
        if (recognizer === host) recognizer = null;
        lastError = error instanceof Error ? error.message : String(error);
        engineState = "error";
      }
      throw error;
    } finally {
      if (generation === loadingGeneration) loadPromise = null;
    }
  });

  return loadPromise;
}

async function stopBackground() {
  generation += 1;
  const previous = recognizer;
  recognizer = null;
  if (previous && benchmarkJob?.host === previous) {
    benchmarkJob.host = null;
    benchmarkJob.warmed = false;
  }
  loadPromise = null;
  engineState = "stopped";
  activeModelDir = "";
  if (previous) await previous.stop();
}

async function transcribeWav(wavBuffer, userDataPath) {
  if (switching) throw new Error("The speech model is switching devices. Please wait a moment.");
  activeTranscriptions += 1;
  try {
    await pauseBenchmark();
    const inst = await startBackground(userDataPath);
    if (!inst) return { text: "", language: "" };
    const { samples, sampleRate } = decodeWavPcm16(wavBuffer);
    if (!samples.length) return { text: "", language: "" };
    const result = await inst.transcribe(samples, sampleRate);
    const text = result && typeof result.text === "string" ? result.text.trim() : "";
    const language = result && typeof result.language === "string" ? result.language.replace(/^<\|?|\|?>$/g, "") : "";
    return { text, language };
  } finally { activeTranscriptions -= 1; }
}

function getStatus(userDataPath) {
  const dir = activeModelDir || resolveModelDir(userDataPath);
  const card = device === "gpu" ? gpu.status(userDataPath) : null;
  const cpuInstalled = card ? isModelInstalled(userDataPath) : dirHasModel(dir);
  return {
    model: MODEL_ID,
    totalBytes: device === "gpu" ? gpu.MODEL_FILES.reduce((sum, file) => sum + file.expectedBytes, 0) : TOTAL_EXPECTED_BYTES,
    installed: card ? card.installed : cpuInstalled,
    cpuInstalled,
    device,
    deviceName: card ? card.device?.name : cpuInfo[0]?.model,
    switching,
    state: engineState,
    error: lastError,
    progress: downloadProgress,
    downloading: Boolean(installPromise),
    benchmarking: benchmarkJob?.device || Boolean(benchmarkJob),
    benchmarkProgress: benchmarkJob?.progress,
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
  pauseBenchmark,
  resumeBenchmark,
  cancelBenchmark,
  speedIdentity,
};
