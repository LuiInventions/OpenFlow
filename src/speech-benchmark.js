"use strict";
const fs = require("node:fs");
const path = require("node:path");

const { METHOD, median, validResult } = require("./benchmark-statistics");

function createSpeechBenchmark({ userData, version, installation, identity, available, isBusy, run, cancel, enabled = () => true, onChange = () => {}, onIdle = () => {}, delayMs = 0, retryMs = 1000 }) {
  const cacheFile = path.join(userData, "speech-speed.json");
  let cache = {}, timer, running = null, closed = false, interrupted = false;
  const states = {};
  const attempts = {};
  const attemptKeys = {};
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) cache = saved;
  } catch {}
  const notify = () => { try { onChange(); } catch {} };
  function hardwareKey(device) { return JSON.stringify({ schema: 2, method: METHOD, device, identity: identity(device) }); }
  function key(device) {
    // The local 1.5.60 test installer used the same app version. Refresh its
    // GPU measurement once while retaining any confirmed hardware result.
    const gpuRevision = device === "gpu" ? 1 : undefined;
    return JSON.stringify({ version, installation, hardware: hardwareKey(device), gpuRevision });
  }
  function confirmed(device) {
    const saved = cache[device]?.confirmed;
    return saved?.identity === hardwareKey(device) && validResult(saved.result) && saved.result.stable ? saved : undefined;
  }
  function status() {
    const eligible = available();
    const result = {};
    for (const device of ["cpu", "gpu"]) {
      const saved = cache[device];
      let signature, previous;
      try { if (eligible[device]) { signature = key(device); previous = confirmed(device)?.result; } } catch {}
      const current = signature && saved?.key === signature && validResult(saved.result) ? saved.result : undefined;
      const state = !eligible[device] ? "unavailable" : current?.stable ? "measured" : states[device] === "measured" ? "pending" : states[device] || (current ? "provisional" : "pending");
      result[device] = { ...current, state, estimated: state !== "measured", ...(previous ? { previousSpeedX: previous.speedX, previousMeasuredAt: previous.measuredAt } : {}) };
    }
    return result;
  }
  function schedule(delay = delayMs) {
    if (closed || !enabled() || running || (timer && delay !== 0)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; tick().catch(() => schedule(retryMs)); }, delay);
    timer.unref?.();
  }
  async function tick() {
    // If only the GPU files are present, wait for the CPU model so the first
    // measurement on this version still runs in CPU, GPU order.
    if (closed || !enabled() || running || !available().cpu) return;
    if (isBusy()) { schedule(retryMs); return; }
    const needs = device => {
      if (!available()[device]) return false;
      const signature = key(device);
      if (attemptKeys[device] !== signature) {
        attemptKeys[device] = signature; attempts[device] = 0;
      }
      // A complete run already includes its stability checks. Keep even a
      // provisional result across restarts instead of benchmarking again later.
      const completed = cache[device]?.key === signature && validResult(cache[device].result);
      return !completed && (attempts[device] || 0) < 1;
    };
    const next = ["cpu", "gpu"].find(needs);
    if (!next) return;
    const signature = key(next);
    interrupted = false;
    states[next] = "measuring";
    const task = { device: next, promise: null };
    running = task;
    notify();
    task.promise = (async () => {
      try {
        const measured = await run(next);
        if (closed || interrupted || !available()[next] || key(next) !== signature) return;
        if (!validResult(measured)) throw new Error("Incomplete speed measurement");
        const previous = confirmed(next);
        const result = { ...measured, measuredAt: new Date().toISOString(), version };
        cache[next] = { key: signature, result, confirmed: measured.stable ? { identity: hardwareKey(next), result } : previous };
        attempts[next] = (attempts[next] || 0) + 1;
        try {
          fs.mkdirSync(userData, { recursive: true });
          const temporary = `${cacheFile}.${process.pid}.tmp`;
          fs.writeFileSync(temporary, JSON.stringify(cache, null, 2));
          fs.renameSync(temporary, cacheFile);
        } catch {}
        states[next] = measured.stable ? "measured" : "provisional";
      } catch {
        states[next] = interrupted ? "pending" : "error";
        if (!interrupted) attempts[next] = (attempts[next] || 0) + 1;
      } finally {
        if (states[next] === "measuring") states[next] = "pending";
        running = null;
        notify();
        if (!closed && enabled()) {
          if (available().cpu && ["cpu", "gpu"].some(needs)) schedule(0);
          else { try { Promise.resolve(onIdle()).catch(() => {}); } catch {} }
        }
      }
    })();
    await task.promise;
  }
  async function interrupt() {
    if (!running) return;
    interrupted = true;
    await cancel();
    await running?.promise;
  }
  async function dispose() {
    closed = true;
    clearTimeout(timer); timer = null;
    await interrupt();
  }
  return { status, schedule, interrupt, dispose, tick };
}
module.exports = { createSpeechBenchmark, median, validResult };
