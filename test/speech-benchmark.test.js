"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), crypto = require("node:crypto");
const { createSpeechBenchmark, median, validResult } = require("../src/speech-benchmark");
const { decodeWavPcm16 } = require("../src/parakeet");
const { result } = require("./helpers/speed-result.cjs");
const { summarize } = require("../src/benchmark-statistics");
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

test("stability compares repeated blocks for each length, not the three different lengths",()=>{
  const stable=result();assert.equal(stable.stable,true);
  assert.equal(validResult({...stable,method:undefined}),false,"old three-run measurements cannot be reused");
  const drifting=result([1,1.3]);assert.equal(drifting.stable,false);assert.ok(drifting.blockChangePercent>5);
  assert.equal(validResult(drifting),false,"an unfinished unstable two-block check is not a complete result");
  assert.equal(result([.7,1,1]).stable,true,"two later consistent blocks can confirm warm-up recovery");
  const noisy=result();for(const block of noisy.blocks)for(let i=0;i<block.samples.length;i++){
    const sample=block.samples[i];sample.speedX*=([.8,.9,1,1.1,1.2])[Math.floor(i/3)];sample.elapsedMs=sample.durationSeconds*1000/sample.speedX;
  }
  assert.equal(summarize(noisy.blocks).stable,false,"matching medians with large within-block variation are provisional");
  const outlier=result();outlier.blocks[0].samples[0].elapsedMs*=10;outlier.blocks[0].samples[0].speedX/=10;
  assert.equal(summarize(outlier.blocks).speedX,10,"an isolated stall does not dominate the median");
  assert.equal(summarize(outlier.blocks).stable,true);
});

test("startup schedules immediately without inspecting external system load",async()=>{
  let started;const gate=new Promise(resolve=>started=resolve);
  const f=fixture({run:async()=>{started();return result();}});
  let deadline;
  try {
    f.service.schedule();
    // The app's background timer is intentionally unref'd. Keep this isolated
    // Node 22 test alive while awaiting it, with an explicit failure deadline.
    await Promise.race([gate,new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error("Automatic benchmark did not start")),3000);})]);
  } finally { clearTimeout(deadline);await f.service.dispose(); }
});

test("complete provisional results are retained without a delayed repeat, including after restart",async()=>{
  let count=0;
  const f=fixture({run:async()=>{count++;return result([.7,1,1.3]);}});
  f.devices({cpu:true,gpu:true});
  await f.service.tick();assert.equal(f.service.status().cpu.state,"provisional");assert.equal(f.service.status().cpu.estimated,true);
  await f.service.tick();
  for(let n=0;n<5;n++)await f.service.tick();
  assert.equal(count,2,"one complete run per CPU/GPU, even when provisional");
  await f.service.dispose();
  const restarted=createSpeechBenchmark(f.options);
  await restarted.tick();await restarted.tick();assert.equal(count,2,"restart preserves completed provisional results");
  assert.equal(restarted.status().cpu.state,"provisional");assert.equal(restarted.status().gpu.state,"provisional");
  await restarted.dispose();
  f.hardware("new-hardware");
  const changed=createSpeechBenchmark(f.options);await changed.tick();assert.equal(count,3,"changed hardware needs a new measurement");await changed.dispose();
});

test("real confirmed slowdowns replace prior speeds while unstable updates preserve them",async()=>{
  const g=fixture();await g.service.tick();await g.service.dispose();
  const update=createSpeechBenchmark({...g.options,version:"new",run:async()=>result([.5,.5])});
  assert.equal(update.status().cpu.previousSpeedX,10);
  await update.tick();assert.equal(update.status().cpu.state,"measured");assert.equal(update.status().cpu.speedX,5);
  await update.dispose();
  const provisional=createSpeechBenchmark({...g.options,version:"later",run:async()=>result([.7,1,1.3])});
  await provisional.tick();assert.equal(provisional.status().cpu.previousSpeedX,5,"unstable values preserve the last confirmed result");
  assert.equal(provisional.status().cpu.state,"provisional");await provisional.dispose();
});

test("short CPU blocks retain outlier resistance and the 5 percent stability checks",()=>{
  const short=result([1,1],3);
  assert.equal(validResult(short),true);assert.equal(short.stable,true);assert.equal(short.samples[0].count,6);
  short.blocks[0].samples[0].elapsedMs*=10;short.blocks[0].samples[0].speedX/=10;
  const isolated=summarize(short.blocks,3);
  assert.equal(isolated.speedX,10);assert.equal(isolated.stable,true);
  assert.equal(result([1,1.3,1.6],3).stable,false,"drift must not become a verified speed");
  const noisy=result([1,1],3);
  for(const block of noisy.blocks)for(let i=0;i<block.samples.length;i++){
    const sample=block.samples[i];sample.speedX*=[.8,1,1.2][Math.floor(i/3)];sample.elapsedMs=sample.durationSeconds*1000/sample.speedX;
  }
  assert.equal(summarize(noisy.blocks,3).stable,false,"within-block noise remains provisional");
  assert.equal(validResult({...short,repeats:2}),false);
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

test("refreshes the GPU result from an earlier build of the same release", async () => {
  const f = fixture();
  f.devices({ cpu: true, gpu: true });
  await f.service.tick();
  await f.service.tick();
  await f.service.dispose();

  const file = path.join(f.userData, "speech-speed.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const { gpuRevision, ...previousKey } = JSON.parse(saved.gpu.key);
  assert.equal(gpuRevision, 1);
  saved.gpu.key = JSON.stringify(previousKey);
  fs.writeFileSync(file, JSON.stringify(saved));

  const release = createSpeechBenchmark(f.options);
  try {
    assert.equal(release.status().cpu.state, "measured");
    assert.equal(release.status().gpu.state, "pending");
    assert.equal(release.status().gpu.previousSpeedX, 10);
    await release.tick();
    await release.tick();
    assert.deepEqual(f.calls, ["cpu", "gpu", "gpu"]);
    assert.equal(release.status().gpu.state, "measured");
  } finally {
    await release.dispose();
  }
});

test("upgrading to 2.0.2 automatically measures CPU before GPU with both old results cached", async () => {
  const f = fixture({ version: "2.0.1" });
  f.devices({ cpu: true, gpu: true });
  await f.service.tick();
  await f.service.tick();
  await f.service.dispose();

  const calls = [];
  let finishCpu, startedCpu, startedGpu;
  const cpuGate = new Promise(resolve => { finishCpu = resolve; });
  const cpuStarted = new Promise(resolve => { startedCpu = resolve; });
  const gpuStarted = new Promise(resolve => { startedGpu = resolve; });
  const release = createSpeechBenchmark({ ...f.options, version: "2.0.2", run: async device => {
    calls.push(device);
    if (device === "cpu") {
      startedCpu();
      await cpuGate;
    } else startedGpu();
    return result();
  }});
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Automatic ordered measurement did not start")), 3000);
  });
  try {
    assert.equal(release.status().cpu.previousSpeedX, 10);
    assert.equal(release.status().gpu.previousSpeedX, 10);
    release.schedule();
    await Promise.race([cpuStarted, timeout]);
    await release.tick();
    assert.deepEqual(calls, ["cpu"]);
    assert.equal(release.status().cpu.state, "measuring");
    assert.equal(release.status().gpu.state, "pending");
    finishCpu();
    await Promise.race([gpuStarted, timeout]);
    assert.equal(release.status().cpu.version, "2.0.2");
    assert.deepEqual(calls, ["cpu", "gpu"]);
  } finally {
    finishCpu();
    clearTimeout(timer);
    await release.dispose();
  }
});

test("a same-version reinstall repeats both checks once, retaining results on an ordinary restart", async () => {
  const f = fixture({ version: "2.0.2", installation: "first-install" });
  f.devices({ cpu: true, gpu: true });
  const secondInstall = { ...f.options, installation: "second-install" };
  const services = [f.service, createSpeechBenchmark(secondInstall)];
  try {
    for (const service of services) {
      await service.tick();
      await service.tick();
      await service.dispose();
    }
    assert.deepEqual(f.calls, ["cpu", "gpu", "cpu", "gpu"]);

    const restarted = createSpeechBenchmark(secondInstall);
    services.push(restarted);
    await restarted.tick();
    assert.deepEqual(f.calls, ["cpu", "gpu", "cpu", "gpu"]);
    assert.equal(restarted.status().gpu.state, "measured");
  } finally {
    await Promise.all(services.map(service => service.dispose()));
  }
});

test("an installed GPU waits for the CPU model before its first measurement", async () => {
  const f = fixture();
  try {
    f.devices({ cpu: false, gpu: true });
    await f.service.tick();
    assert.deepEqual(f.calls, []);
    f.devices({ cpu: true, gpu: true });
    await f.service.tick();
    await f.service.tick();
    assert.deepEqual(f.calls, ["cpu", "gpu"]);
  } finally {
    await f.service.dispose();
  }
});
