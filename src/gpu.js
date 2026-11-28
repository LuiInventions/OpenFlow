"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { downloadFile } = require("./model-download");
const { createDownloadEstimate } = require("./download-time");
const packages = require("./gpu-packages.json");
const run = promisify(execFile);
const VERSION = "1.13.4";
const MODEL_REVISION = "5fcc0122fe87e8365e339e467af90c67b746218f";
const MODEL_FILES = [
  ["encoder.onnx", 41838346, "36b758364dfddce472b9a9f75bf6049bbd35c886d7927e3eda80d4ceb3348512"],
  ["encoder.weights", 2435420160, "3af3f51af5f2d01dbbf5af47d42c7962a2c205f11004254bb4f2b979862f39a8"],
  ["decoder.onnx", 47233744, "caed31af1bb08edcc09a01a1c3cbb4d4eb5bfdb9c4e5f307012f84bbf5dbfdbc"],
  ["joiner.onnx", 25286331, "0f294e5ba9021a3d80e492de94abe4c116f0afce78452c7debb5dd07690d0340"],
  ["tokens.txt", 93939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"],
].map(([name, expectedBytes, sha256]) => ({ name, expectedBytes, sha256, label: "Parakeet v3 GPU model", url: `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3/resolve/${MODEL_REVISION}/${name}` }));
const BUILDS = {
  cuda11: { label: "CUDA 11.8 · cuDNN 8", minDriver: "522.06", name: `sherpa-onnx-v${VERSION}-win-x64-cuda.tar.bz2`, expectedBytes: 221905418, sha256: "9cc16169fb073ab0acd304ae144ccad21af03e8360921a12285105599f0f692a" },
  cuda12: { label: "CUDA 12.8 · cuDNN 9", minDriver: "572.61", name: `sherpa-onnx-v${VERSION}-cuda-12.x-cudnn-9.x-win-x64-cuda.tar.bz2`, expectedBytes: 310807279, sha256: "11b56076060c109e16d85eba3acfb03f6d0c4a738ecd2a99dd45eb689b2051a4" },
};
let detection = { checked: false, available: false, reason: "Checking for a compatible NVIDIA graphics card…", devices: [] };
let detectionPromise;
let installing;
let controller;
let progress = null;

function versionAtLeast(value, minimum) {
  const a = value.split(".").map(Number), b = minimum.split(".").map(Number);
  return a[0] > b[0] || (a[0] === b[0] && (a[1] || 0) >= (b[1] || 0));
}
function selectDevice(device) {
  const cc = Number(device.compute);
  if (![5, 5.2, 6, 6.1, 7, 7.5, 8, 8.6, 8.9, 9, 10, 12].includes(cc)) return { ...device, compatible: false, reason: "This graphics card is not supported by the available GPU packages." };
  // Keep pre-Turing cards on the pinned legacy ONNX Runtime package.
  const build = cc < 7.5 ? "cuda11" : "cuda12";
  if (!versionAtLeast(device.driver, BUILDS[build].minDriver)) return { ...device, compatible: false, reason: `Update the NVIDIA graphics driver to ${BUILDS[build].minDriver} or newer to enable GPU dictation.` };
  if (device.memoryMb < 4096) return { ...device, compatible: false, reason: "GPU dictation needs at least 4 GB of graphics memory. CPU dictation is available." };
  return { ...device, build, compatible: true };
}
function parseDevices(output) {
  return output.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [index, name, compute, driver, memory, uuid] = line.split(",").map(x => x.trim());
    if (!/^\d+$/.test(index) || !/^\d+\.\d+$/.test(compute) || !/^\d+\.\d+$/.test(driver) || !Number.isFinite(Number(memory))) return { name: name || "NVIDIA GPU", compatible: false, reason: "The graphics card could not be identified reliably. Please update its driver and check again." };
    return selectDevice({ index: Number(index), name, compute, driver, memoryMb: Number(memory), uuid });
  });
}
async function detect(force = false) {
  if (!force && detection.checked) return detection;
  if (detectionPromise) return detectionPromise;
  detectionPromise = (async () => {
    try {
      if (process.platform !== "win32" || process.arch !== "x64") throw new Error("unsupported");
      const candidates = [path.join(process.env.SystemRoot || "C:\\Windows", "System32", "nvidia-smi.exe")];
      if (process.env.ProgramW6432) candidates.push(path.join(process.env.ProgramW6432, "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe"));
      let output;
      for (const executable of candidates) {
        try { output = (await run(executable, ["--query-gpu=index,name,compute_cap,driver_version,memory.total,uuid", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 10000 })).stdout; break; } catch {}
      }
      const devices = output ? parseDevices(output) : [];
      const device = devices.filter(x => x.compatible).sort((a, b) => b.memoryMb - a.memoryMb)[0];
      detection = { checked: true, available: Boolean(device), device, devices, reason: device ? `${device.name} · ${Math.round(device.memoryMb / 1024)} GB graphics memory` : devices[0]?.reason || "No compatible NVIDIA graphics card was found. CPU dictation is available." };
    } catch { detection = { checked: true, available: false, devices: [], reason: "GPU dictation is available on supported NVIDIA graphics cards on Windows x64." }; }
    return detection;
  })().finally(() => { detectionPromise = null; });
  return detectionPromise;
}
const root = userData => path.join(userData, "gpu", `sherpa-${VERSION}`);
const modelDir = userData => path.join(root(userData), "parakeet-v3-fp32");
const nativeDir = (userData, build) => path.join(root(userData), build, "native");
function installed(userData, build = detection.device?.build) {
  if (!build) return false;
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(nativeDir(userData, build), "installed.json"), "utf8"));
    return receipt.version === VERSION && receipt.files.every(f => fs.statSync(path.join(nativeDir(userData, build), f.name)).size === f.size)
      && MODEL_FILES.every(f => fs.statSync(path.join(modelDir(userData), f.name)).size === f.expectedBytes);
  } catch { return false; }
}
function plan(userData) {
  if (!detection.available) throw new Error(detection.reason);
  const build = detection.device.build;
  const runtime = { ...BUILDS[build], label: "Speech recognition GPU engine", archive: true, url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${VERSION}/${BUILDS[build].name}` };
  const files = [runtime, ...packages[build], ...MODEL_FILES];
  return { device: detection.device, build, runtime: BUILDS[build].label, installed: installed(userData), files, totalBytes: files.reduce((sum, f) => sum + f.expectedBytes, 0) };
}
async function hashMatches(file, expected) {
  try { const h = createHash("sha256"); for await (const chunk of createReadStream(file)) h.update(chunk); return h.digest("hex") === expected; } catch { return false; }
}
async function walk(dir) {
  const result = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...await walk(full)); else if (entry.isFile()) result.push(full);
  }
  return result;
}
function archiveMembers(listing) {
  const entries = listing.split(/\r?\n/).filter(Boolean);
  if (entries.some(p => /(^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$))/.test(p))) throw new Error("The GPU package contains an invalid file path.");
  return entries.filter(p => (/\.dll$/i.test(p) && !/cudnn_(?:adv|cnn|ops)_train64_8\.dll$/i.test(p)) || /licen[sc]e|copying|notice/i.test(path.basename(p)));
}
async function withConcurrency(items, limit, task, onError = () => {}) {
  let next = 0;
  let error;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!error && next < items.length) {
      const item = items[next++];
      try { await task(item); } catch (caught) { if (!error) { error = caught; onError(error); } }
    }
  }));
  if (error) throw error;
}
function install(userData, onProgress = () => {}, options = {}) {
  if (installing) return installing;
  const selected = plan(userData);
  controller = new AbortController();
  let lastPublished = {}, lastPublishedAt = 0;
  const activeFiles = new Map();
  const received = new Map();
  const estimate = createDownloadEstimate();
  const publish = value => {
    const downloaded = [...received.values()].reduce((sum, bytes) => sum + bytes, 0);
    progress = { downloadedMb: +(downloaded / 1048576).toFixed(0), totalMb: +(selected.totalBytes / 1048576).toFixed(0),
      percent: Math.floor(downloaded / selected.totalBytes * 100), ...value,
      activeFiles: [...activeFiles.values()].map(file => ({ ...file })) };
    progress.remainingSeconds = estimate.remaining(selected.totalBytes - downloaded,
      progress.activeFiles.some(file => file.phase === "downloading" || file.phase === "retrying"));
    const signature = progress.activeFiles.map(file => `${file.name}:${file.phase}`).join("|");
    if (signature !== lastPublished.signature || ["error", "complete"].includes(value.phase) || Date.now() - lastPublishedAt >= 200) {
      lastPublished = { ...value, signature }; lastPublishedAt = Date.now(); onProgress(progress);
    }
  };
  installing = (async () => {
    const cache = path.join(root(userData), "downloads");
    const native = nativeDir(userData, selected.build);
    await fsp.mkdir(cache, { recursive: true });
    const disk = await fsp.statfs(cache);
    // Downloads, extracted libraries, and the FP32 model coexist during setup.
    if (disk.bavail * disk.bsize < 10 * 1073741824) throw new Error("Please free at least 10 GB on the installation drive before setting up GPU dictation.");
    await fsp.mkdir(modelDir(userData), { recursive: true });
    await fsp.mkdir(native, { recursive: true });
    // Never leave an earlier receipt marking a partial repair as installed.
    await fsp.unlink(path.join(native, "installed.json")).catch(() => {});
    let extractionChain = Promise.resolve();
    const report = (file, bytes, phase = "downloading") => {
      received.set(file.name, bytes);
      if (activeFiles.has(file.name)) activeFiles.set(file.name, { name: file.name, label: file.label, phase, receivedBytes: bytes, totalBytes: file.expectedBytes });
      publish({ phase: phase === "complete" || phase === "waiting" ? "checking" : phase, label: file.label, currentFile: file.name });
    };
    // Overlap the model download with runtime packages, with two transfers at most.
    await withConcurrency([...selected.files].sort((a, b) => b.expectedBytes - a.expectedBytes), 2, async file => {
      controller.signal.throwIfAborted();
      const receiptPath = path.join(native, `package-${file.sha256}.json`);
      if (file.archive) {
        try {
          const receipt = JSON.parse(await fsp.readFile(receiptPath, "utf8"));
          if (receipt.sha256 === file.sha256 && receipt.files.length && receipt.files.every(f => fs.statSync(path.join(native, f.name)).size === f.size)) { report(file, file.expectedBytes); return; }
        } catch {}
      }
      const destination = path.join(file.archive ? cache : modelDir(userData), file.name);
      activeFiles.set(file.name, { name: file.name, label: file.label, phase: "checking", receivedBytes: 0, totalBytes: file.expectedBytes });
      publish({ phase: "checking", label: file.label, currentFile: file.name });
      if (!await hashMatches(destination, file.sha256)) await downloadFile({ ...options, url: file.url, destination, expectedBytes: file.expectedBytes, expectedSha256: file.sha256, signal: controller.signal, onProgress: p => {
        estimate.record(file.name, p.receivedBytes, p.phase);
        report(file, p.receivedBytes, p.phase || "downloading");
      } });
      report(file, file.expectedBytes, file.archive ? "waiting" : "complete");
      if (file.archive) {
        extractionChain = extractionChain.then(async () => {
          controller.signal.throwIfAborted();
          report(file, file.expectedBytes, "extracting");
          const extracted = path.resolve(cache, file.name + ".extracted");
          if (!extracted.startsWith(path.resolve(cache) + path.sep)) throw new Error("Invalid GPU extraction path.");
          await fsp.rm(extracted, { recursive: true, force: true });
          await fsp.mkdir(extracted, { recursive: true });
          const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
          // Pinned, hashed upstream archives only; inspect paths before extraction.
          const listing = (await run(tar, ["-tf", destination], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60000 })).stdout;
          const members = archiveMembers(listing);
          if (!members.length) throw new Error("The GPU package contains no runtime files.");
          await run(tar, ["-xf", destination, "-C", extracted, ...members], { windowsHide: true, timeout: 180000, signal: controller.signal });
          const installedFiles = [];
          for (const source of await walk(extracted)) {
            if (/\.dll$/i.test(source)) {
              const name = path.basename(source);
              await fsp.rename(source, path.join(native, name));
              installedFiles.push({ name, size: fs.statSync(path.join(native, name)).size });
            }
            if (/licen[sc]e|copying|notice/i.test(path.basename(source))) {
              const licenses = path.join(native, "licenses"); await fsp.mkdir(licenses, { recursive: true });
              const name = path.join("licenses", file.name + "-" + path.basename(source));
              await fsp.copyFile(source, path.join(native, name));
              installedFiles.push({ name, size: fs.statSync(path.join(native, name)).size });
            }
          }
          // The extraction tree is disposable and always below this installation's downloads directory.
          await fsp.rm(extracted, { recursive: true, force: true });
          await fsp.writeFile(receiptPath, JSON.stringify({ sha256: file.sha256, files: installedFiles }));
        });
        await extractionChain;
      }
      activeFiles.delete(file.name);
      publish({ phase: activeFiles.size ? "downloading" : "checking", label: "GPU engine and model" });
    }, error => controller.abort(error));
    controller.signal.throwIfAborted();
    const localRequire = createRequire(require.resolve("sherpa-onnx-node"));
    const addon = localRequire.resolve("sherpa-onnx-win-x64/sherpa-onnx.node");
    const nativeVersion = localRequire("sherpa-onnx-win-x64/package.json").version;
    if (nativeVersion !== VERSION) throw new Error("The speech engine version does not match the GPU package.");
    await fsp.copyFile(addon, path.join(native, "sherpa-onnx.node"));
    const files = (await fsp.readdir(native)).filter(n => /\.(dll|node)$/i.test(n)).map(name => ({ name, size: fs.statSync(path.join(native, name)).size }));
    for (const name of ["onnxruntime.dll", "onnxruntime_providers_cuda.dll", "sherpa-onnx-c-api.dll", selected.build === "cuda11" ? "cufft64_10.dll" : "cufft64_11.dll", selected.build === "cuda11" ? "cudnn64_8.dll" : "cudnn64_9.dll"]) if (!files.some(f => f.name === name)) throw new Error("A required GPU component is missing. Please retry the installation.");
    await fsp.writeFile(path.join(native, "installed.json"), JSON.stringify({ version: VERSION, files }));
    publish({ phase: "complete", label: "GPU components installed", percent: 100 });
    return selected;
  })().catch(error => { activeFiles.clear(); publish({ phase: "error", error: error.message, label: "Installation interrupted. You can retry; completed downloads are kept." }); throw error; })
    .finally(() => { installing = null; controller = null; });
  return installing;
}
function status(userData) { return { ...detection, installed: installed(userData), installing: Boolean(installing), progress }; }
function cancel() { controller?.abort(new Error("GPU installation paused. You can resume it later.")); }
module.exports = { detect, status, plan, install, cancel, modelDir, nativeDir, parseDevices, selectDevice, versionAtLeast, archiveMembers, withConcurrency, MODEL_FILES, BUILDS };
