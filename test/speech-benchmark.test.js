"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), crypto = require("node:crypto");
const { createSpeechBenchmark, median, validResult } = require("../src/speech-benchmark");
const { decodeWavPcm16 } = require("../src/parakeet");
const result = () => ({ samples: [10, 30, 60].map((durationSeconds, i) => ({ durationSeconds, elapsedMs: [1000, 2000, 10000][i], speedX: [10, 15, 6][i] })), speedX: 10 });
function fixture(overrides = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "openflow-speed-test-"));
  let hardware = "cpu-v1", busy = false, devices = { cpu: true, gpu: false };
  const calls = [];
  const options = { userData, version: "1.5.52", identity: device => `${device}:${hardware}`, available: () => devices, isBusy: () => busy, run: async device => { calls.push(device); return result(); }, cancel: async () => {}, ...overrides };
  const service = createSpeechBenchmark(options);
  return { userData, service, options, calls, hardware: value => { hardware = value; }, busy: value => { busy = value; }, devices: value => { devices = value; } };
}

test("median is taken over the three throughput ratios, not durations or an arithmetic mean", () => {
  assert.equal(median([10, 15, 6]), 10);
  assert.equal(validResult(result()), true);
  assert.equal(validResult({ ...result(), speedX: 31 / 3 }), false);
  assert.equal(validResult({ ...result(), samples: result().samples.slice(0, 2) }), false);
  assert.equal(validResult({ ...result(), samples: result().samples.map(s => ({ ...s, elapsedMs: 0 })) }), false);
});

test("all bundled files contain exactly 10, 30 and 60 seconds of non-silent 16 kHz audio", () => {
  const manifest = require("../src/benchmark-audio/manifest.json");
  assert.deepEqual(manifest.files.map(f => f.durationSeconds), [10, 30, 60]);
  for (const file of manifest.files) {
    const bytes = fs.readFileSync(path.join(__dirname, "../src/benchmark-audio", file.name));
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), file.sha256);
    const audio = decodeWavPcm16(bytes);
    assert.equal(audio.sampleRate, 16000);
    assert.equal(audio.samples.length, file.durationSeconds * 16000);
    assert.ok(audio.samples.some(sample => Math.abs(sample) > .05));
  }
});

test("runs without dictation and persists a complete result; same-version restarts reuse it", async () => {
  const f = fixture();
  assert.equal(f.service.status().cpu.state, "pending");
  await f.service.tick();
  await f.service.tick();
  assert.deepEqual(f.calls, ["cpu"]);
  assert.equal(f.service.status().cpu.speedX, 10);
  const restarted = createSpeechBenchmark(f.options);
  await restarted.tick();
  assert.deepEqual(f.calls, ["cpu"]);
  assert.equal(restarted.status().cpu.estimated, false);
  await restarted.dispose(); await f.service.dispose();
});

test("new application versions and hardware changes invalidate a previous result", async () => {
  const f = fixture(); await f.service.tick();
  f.hardware("cpu-v2");
  assert.equal(f.service.status().cpu.state, "pending");
  await f.service.tick(); assert.equal(f.calls.length, 2);
  const updated = createSpeechBenchmark({ ...f.options, version: "1.5.53" });
  assert.equal(updated.status().cpu.state, "pending");
  await updated.tick(); assert.equal(f.calls.length, 3);
  await updated.dispose(); await f.service.dispose();
});

test("busy capture defers the work; absent models never start a job", async () => {
  const f = fixture(); f.busy(true); await f.service.tick(); assert.equal(f.calls.length, 0);
  f.busy(false); f.devices({cpu:false,gpu:false}); await f.service.tick(); assert.equal(f.calls.length, 0);
  assert.equal(f.service.status().gpu.state, "unavailable");
  f.devices({cpu:true,gpu:false}); await f.service.tick(); assert.deepEqual(f.calls, ["cpu"]);
  await f.service.dispose();
});

test("GPU installation schedules a distinct GPU result and retains the CPU result", async () => {
  const f = fixture(); await f.service.tick();
  f.devices({cpu:true,gpu:true}); await f.service.tick();
  assert.deepEqual(f.calls, ["cpu","gpu"]);
  assert.equal(f.service.status().cpu.speedX,10); assert.equal(f.service.status().gpu.speedX,10);
  await f.service.dispose();
});

test("user activity cancels the worker, never caches partial timing, and can retry", async () => {
  let rejectRun, calls = 0, cancelled = 0;
  const f = fixture({ run: async () => { calls++; return new Promise((_, reject) => { rejectRun = reject; }); }, cancel: async () => { cancelled++; rejectRun(new Error("cancelled")); } });
  const first = f.service.tick();
  await f.service.tick(); assert.equal(calls, 1);
  assert.equal(f.service.status().cpu.state, "measuring");
  await f.service.interrupt(); await first;
  assert.equal(cancelled, 1); assert.equal(f.service.status().cpu.state, "pending");
  assert.equal(fs.existsSync(path.join(f.userData,"speech-speed.json")), false);
  await f.service.dispose();
});

test("a hardware change during measurement discards the obsolete result", async () => {
  let finish;
  const f = fixture({ run: () => new Promise(resolve => { finish = resolve; }) });
  const pending = f.service.tick(); f.hardware("changed"); finish(result()); await pending;
  assert.equal(f.service.status().cpu.state,"pending");
  assert.equal(fs.existsSync(path.join(f.userData,"speech-speed.json")),false);
  await f.service.dispose();
});

test("corrupt cache is ignored and a failing CPU does not starve the GPU", async () => {
  const f = fixture({run:async device=>{if(device==="cpu")throw new Error("failed");return result();}});
  f.devices({cpu:true,gpu:true});
  fs.writeFileSync(path.join(f.userData,"speech-speed.json"),"{broken");
  await f.service.tick(); assert.equal(f.service.status().cpu.state,"error");
  await f.service.tick(); assert.equal(f.service.status().gpu.state,"measured");
  await f.service.dispose();
});

test("valid JSON with an invalid cache shape and detached UI observers cannot break the speed check", async () => {
  const f = fixture(); await f.service.dispose();
  fs.writeFileSync(path.join(f.userData,"speech-speed.json"),"null");
  const service=createSpeechBenchmark({...f.options,onChange:()=>{throw new Error("Window closed");},onIdle:()=>{throw new Error("Window closed");}});
  assert.equal(service.status().cpu.state,"pending");
  await service.tick();assert.equal(service.status().cpu.state,"measured");
  await service.dispose();
});
