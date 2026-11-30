"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const gpu = require("../src/gpu");
const { createDownloadEstimate } = require("../src/download-time");

test("download time aggregates parallel transfers without counting resumed bytes", () => {
  let time = 0;
  const estimate = createDownloadEstimate(() => time);
  estimate.record("first", 900, "downloading");
  estimate.record("second", 0, "downloading");
  assert.equal(estimate.remaining(1000, true), null);
  time = 2000;
  estimate.record("first", 1000, "downloading");
  estimate.record("second", 100, "downloading");
  assert.equal(estimate.remaining(800, true), 8);
});

test("download time stays stable for five seconds and smooths rate changes", () => {
  let time = 0;
  const estimate = createDownloadEstimate(() => time);
  estimate.record("file", 0, "downloading");
  time = 2000; estimate.record("file", 200, "downloading");
  assert.equal(estimate.remaining(800, true), 8);
  time = 3000; estimate.record("file", 300, "downloading");
  assert.equal(estimate.remaining(700, true), 8);
  time = 7000; estimate.record("file", 1200, "downloading");
  assert.equal(estimate.remaining(1000, true), 8); // 75% old + 25% new rate = 125 B/s.
});

test("download time hides stale, completed and installation-only estimates", () => {
  let time = 0;
  const estimate = createDownloadEstimate(() => time);
  estimate.record("file", 0, "downloading");
  time = 2000; estimate.record("file", 200, "downloading");
  assert.equal(estimate.remaining(800, true), 8);
  time = 13000; assert.equal(estimate.remaining(800, true), null);
  assert.equal(estimate.remaining(800, false), null);
  assert.equal(estimate.remaining(0, true), null);
});

test("verified cached files and retries do not produce a false download rate", () => {
  let time = 0;
  const estimate = createDownloadEstimate(() => time);
  estimate.record("cached", 1000000, "verifying");
  assert.equal(estimate.remaining(1000, false), null);
  estimate.record("file", 900, "retrying");
  time = 10000; estimate.record("file", 900, "downloading");
  assert.equal(estimate.remaining(100, true), null);
});

test("GPU setup extracts inference DLLs and licenses without developer or training files", () => {
  assert.deepEqual(gpu.archiveMembers("pkg/bin/cudnn64_8.dll\npkg/bin/cudnn_ops_infer64_8.dll\npkg/bin/cudnn_ops_train64_8.dll\npkg/include/cudnn.h\npkg/lib/cudnn.lib\npkg/LICENSE.txt\n"), ["pkg/bin/cudnn64_8.dll", "pkg/bin/cudnn_ops_infer64_8.dll", "pkg/LICENSE.txt"]);
  for (const member of ["../outside.dll", "C:\\outside.dll", "/outside.dll"]) assert.throws(() => gpu.archiveMembers(member), /invalid file path/);
});
const device = (compute, driver = "580.00", memoryMb = 8192) => ({ index: 0, name: "NVIDIA test GPU", compute, driver, memoryMb });
test("GPU package selection covers legacy, modern and Blackwell cards with independent driver floors", () => {
  for (const cc of ["5.0", "5.2", "6.0", "6.1", "7.0"]) assert.equal(gpu.selectDevice(device(cc)).build, "cuda11");
  for (const cc of ["7.5", "8.0", "8.6", "8.9", "9.0", "10.0", "12.0"]) assert.equal(gpu.selectDevice(device(cc)).build, "cuda12");
  assert.equal(gpu.selectDevice(device("6.1", "522.06")).compatible, true);
  assert.equal(gpu.selectDevice(device("6.1", "520.06")).compatible, false);
  assert.equal(gpu.selectDevice(device("12.0", "572.61")).compatible, true);
  assert.equal(gpu.selectDevice(device("12.0", "560.94")).compatible, false);
  for (const cc of ["3.5", "12.1", "13.0", "N/A", ""]) assert.equal(gpu.selectDevice(device(cc)).compatible, false);
  assert.equal(gpu.selectDevice(device("8.6", "580.00", 2048)).compatible, false);
});
test("GPU query parsing retains the selected device UUID and fails closed on malformed rows", () => {
  const parsed = gpu.parseDevices("0, GTX 1080, 6.1, 560.94, 8192, GPU-first\r\n1, RTX 5090, 12.0, 580.00, 32768, GPU-second\r\n");
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].build, "cuda11");
  assert.equal(parsed[1].uuid, "GPU-second");
  assert.equal(parsed[1].build, "cuda12");
  assert.deepEqual(gpu.parseDevices(""), []);
  assert.equal(gpu.parseDevices("0, NVIDIA, N/A, 580.00, N/A")[0].compatible, false);
});
test("every GPU download is pinned and hashed, including external FP32 encoder weights", () => {
  for (const group of Object.values(require("../src/gpu-packages.json"))) for (const f of group) {
    assert.match(f.url, /^https:\/\/files\.pythonhosted\.org\//);
    assert.match(f.sha256, /^[a-f0-9]{64}$/); assert.ok(f.expectedBytes > 0);
  }
  assert.ok(gpu.MODEL_FILES.some(f => f.name === "encoder.weights"));
  for (const f of gpu.MODEL_FILES) { assert.match(f.url, /resolve\/[a-f0-9]{40}\//); assert.match(f.sha256, /^[a-f0-9]{64}$/); }
});

test("GPU installation downloads one component at a time and stops after a failure", async () => {
  const filename = path.resolve(__dirname, "../src/gpu.js");
  const realRequire = createRequire(filename), events = [], writes = [];
  const downloads = [];
  let active = 0, failAt = 0;
  const dlls = ["onnxruntime.dll", "onnxruntime_providers_cuda.dll", "sherpa-onnx-c-api.dll", "cufft64_10.dll", "cudnn64_8.dll"];
  const missing = () => { throw new Error("Not downloaded yet"); };
  const fakeFs = { readFileSync: missing, statSync: () => ({size:1}), createReadStream: missing };
  const fakeFsp = {
    mkdir: async()=>{}, statfs: async()=>({bavail:100*1024*1024,bsize:4096}), unlink: async()=>{},
    readFile: async()=>missing(), rm: async()=>{}, rename: async()=>{}, copyFile: async()=>{},
    writeFile: async(file,data)=>writes.push({file,data}),
    readdir: async(_dir,options)=>options?.withFileTypes ? dlls.map(name=>({name,isDirectory:()=>false,isFile:()=>true})) : dlls,
  };
  const fakeAddonRequire = () => ({version:"1.13.4"});
  fakeAddonRequire.resolve = () => "prebuilt/sherpa-onnx.node";
  const loaded = {exports:{}};
  vm.runInNewContext(fs.readFileSync(filename,"utf8"),{
    module:loaded,process:{platform:"win32",arch:"x64",env:{}},AbortController,Buffer,Date,
    require: Object.assign(name => name === "node:fs" ? fakeFs : name === "node:fs/promises" ? fakeFsp
      : name === "node:module" ? {createRequire:()=>fakeAddonRequire}
      : name === "node:util" ? {promisify:()=>async(_exe,args)=>({stdout:args[0]==="-tf"?"pkg/bin/onnxruntime.dll\n":"0, Test GPU, 6.1, 560.94, 8192, GPU-test\n"})}
      : name === "node:child_process" ? {execFile:(_exe,args,_options,callback)=>callback(null,args[0]==="-tf"?"pkg/bin/onnxruntime.dll\n":"0, Test GPU, 6.1, 560.94, 8192, GPU-test\n","")}
      : name === "./model-download" ? {downloadFile:async options=>{
        assert.equal(++active, 1);
        downloads.push(path.basename(options.destination));
        options.onProgress({receivedBytes:Math.floor(options.expectedBytes/2),phase:"downloading"});
        await new Promise(resolve=>setImmediate(resolve));
        active--;
        if (downloads.length === failAt) throw new Error("Interrupted download");
        options.onProgress({receivedBytes:options.expectedBytes,phase:"verifying"});
      }} : realRequire(name),{resolve:realRequire.resolve}),
  },{filename});
  await loaded.exports.detect();
  const plan = loaded.exports.plan("isolated-profile");
  const status = loaded.exports.status("isolated-profile");
  assert.equal(plan.estimatedMinutes, status.estimatedMinutes);
  assert.equal(status.totalBytes, plan.files.reduce((sum, file) => sum + file.expectedBytes, 0));
  assert.ok(plan.estimatedMinutes > 0);
  failAt = 2;
  await assert.rejects(loaded.exports.install("isolated-profile", value=>events.push(value)), /Interrupted download/);
  assert.equal(downloads.length, 2);
  assert.equal(events.at(-1).phase, "error");
  assert.equal(events.at(-1).activeFiles.length, 0);
  downloads.length = 0;
  events.length = 0;
  failAt = 0;
  await loaded.exports.install("isolated-profile",value=>events.push(value));
  assert.deepEqual(downloads, Array.from(plan.files, file=>file.name));
  assert.ok(events.every(event=>event.activeFiles.length<=1));
  const files = events.flatMap(event=>Array.from(event.activeFiles)).filter(file=>file.phase==="downloading");
  assert.deepEqual(files.map(file=>file.name), downloads);
  assert.ok(files.every(file=>file.label && file.receivedBytes>0 && file.totalBytes>file.receivedBytes));
  assert.ok(events.some(event=>event.activeFiles.some(file=>file.phase==="verifying")));
  assert.ok(events.some(event=>event.activeFiles.some(file=>file.phase==="extracting")));
  assert.equal(events.at(-1).phase,"complete");assert.equal(events.at(-1).activeFiles.length,0);
  assert.equal(events.at(-1).percent,100);
  assert.ok(writes.some(write=>path.basename(write.file)==="installed.json"));
});

function engineFixture(failGpu = false, cache = {}) {
  const filename = path.resolve(__dirname, "../src/parakeet.js");
  const realRequire = createRequire(filename);
  const sizes = new Map([["tokens.txt", 93939], ["joiner.int8.onnx", 6355277], ["decoder.int8.onnx", 11845274], ["encoder.int8.onnx", 652282294]]);
  const hosts = [];
  let cacheReads = 0, cacheWrites = 0;
  const fakeGpu = { MODEL_FILES: gpu.MODEL_FILES, status: () => ({ available: true, installed: true, device: { index: 1, uuid: "GPU-second", build: "cuda12" } }), modelDir: () => "gpu-model", nativeDir: () => "gpu-native" };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module, __dirname: path.dirname(filename), Buffer, AbortController, process: { env: {} },
    require: name => name === "node:fs" ? { existsSync: () => true, statSync: f => ({ size: sizes.get(path.basename(f)) }), readFileSync: f => { cacheReads++; if (!(f in cache)) throw new Error("No cache"); return cache[f]; }, writeFileSync: (f, data) => { cacheWrites++; cache[f] = data; } } : name === "./gpu" ? fakeGpu : name === "./parakeet-host" ? {
      createHost(config, nativePath, deviceId) {
        const host = { provider: config.modelConfig.provider, nativePath, deviceId, stopped: false, ready: async () => { if (failGpu && nativePath) throw new Error("Unsupported GPU kernel"); return { speedX: nativePath ? 80 : null }; }, stop: async () => { host.stopped = true; }, transcribe: async () => ({ text: "test" }) };
        hosts.push(host); return host;
      },
    } : realRequire(name),
  }, { filename });
  return { engine: module.exports, hosts, cacheAccess: () => ({ reads: cacheReads, writes: cacheWrites }) };
}
test("a confirmed device switch releases the old process, loads FP32 on the selected GPU, and switches back", async () => {
  const { engine, hosts } = engineFixture();
  await engine.startBackground("profile");
  await engine.switchDevice("gpu", "profile");
  assert.equal(hosts[0].stopped, true);
  assert.equal(hosts[1].provider, "cuda");
  assert.equal(hosts[1].deviceId, "GPU-second");
  assert.equal(engine.getStatus("profile").device, "gpu");
  await engine.switchDevice("cpu", "profile");
  assert.equal(hosts[1].stopped, true);
  assert.equal(hosts[2].provider, "cpu");
  assert.equal(engine.getStatus("profile").state, "ready");
});
test("failed GPU activation rolls back to the previous ready CPU engine", async () => {
  const { engine, hosts } = engineFixture(true);
  await engine.startBackground("profile");
  await assert.rejects(engine.switchDevice("gpu", "profile"), /Unsupported GPU kernel/);
  assert.equal(hosts[1].stopped, true);
  assert.equal(engine.getStatus("profile").device, "cpu");
  assert.equal(engine.getStatus("profile").state, "ready");
  assert.equal(engine.getStatus("profile").switching, false);
});

test("device loading and dictation never read or write personalized performance measurements", async () => {
  const { engine, cacheAccess } = engineFixture();
  await engine.switchDevice("gpu", "profile");
  assert.equal(engine.getStatus("profile").speedX, undefined);
  const wav = require("../src/audio").encodeWav(new Float32Array(16000), 16000);
  await engine.transcribeWav(wav, "profile");
  await engine.switchDevice("cpu", "profile");
  assert.equal(engine.getStatus("profile").speeds, undefined);
  assert.deepEqual(cacheAccess(), { reads: 0, writes: 0 });
});
