"use strict";
const fs = require("node:fs");
const path = require("node:path");

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}
function validResult(result) {
  return result?.samples?.length === 3 && result.samples.every((sample, i) =>
    sample.durationSeconds === [10, 30, 60][i] && Number.isFinite(sample.elapsedMs) && sample.elapsedMs > 0 &&
    Number.isFinite(sample.speedX) && sample.speedX > 0 && Math.abs(sample.speedX - sample.durationSeconds * 1000 / sample.elapsedMs) < 1e-6
  ) && Number.isFinite(result.speedX) && Math.abs(result.speedX - median(result.samples.map(s => s.speedX))) < 1e-6;
}

function createSpeechBenchmark({ userData, version, identity, available, isBusy, run, cancel, onChange = () => {}, onIdle = () => {}, delayMs = 12000, retryMs = 5000 }) {
  const cacheFile = path.join(userData, "speech-speed.json");
  let cache = {}, timer, running = null, closed = false, interrupted = false;
  const states = {};
  const retryAfter = {};
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) cache = saved;
  } catch {}
  const notify = () => { try { onChange(); } catch {} };
  function key(device) { return JSON.stringify({ schema: 1, version, device, identity: identity(device) }); }
  function status() {
    const eligible = available();
    const result = {};
    for (const device of ["cpu", "gpu"]) {
      const saved = cache[device];
      let signature;
      try { if (eligible[device]) signature = key(device); } catch {}
      result[device] = signature && saved?.key === signature && validResult(saved.result)
        ? { ...saved.result, state: "measured", estimated: false }
        : { state: eligible[device] ? (states[device] === "measured" ? "pending" : states[device] || "pending") : "unavailable", estimated: true };
    }
    return result;
  }
  function schedule(delay = delayMs) {
    if (closed || timer || running) return;
    timer = setTimeout(() => { timer = null; tick().catch(() => schedule(retryMs)); }, delay);
    timer.unref?.();
  }
  async function tick() {
    if (closed || running) return;
    if (isBusy()) { schedule(retryMs); return; }
    const next = ["cpu", "gpu"].find(device => available()[device] && status()[device].state !== "measured" && Date.now() >= (retryAfter[device] || 0));
    if (!next) {
      if (["cpu", "gpu"].some(device => available()[device] && status()[device].state !== "measured")) schedule(60000);
      return;
    }
    const signature = key(next);
    interrupted = false;
    states[next] = "measuring";
    const task = { device: next, promise: null };
    running = task;
    notify();
    task.promise = (async () => {
      try {
        const measured = await run(next);
        if (closed || interrupted || isBusy() || !available()[next] || key(next) !== signature) return;
        if (!validResult(measured)) throw new Error("Incomplete speed measurement");
        cache[next] = { key: signature, result: { ...measured, measuredAt: new Date().toISOString(), version } };
        try {
          fs.mkdirSync(userData, { recursive: true });
          const temporary = `${cacheFile}.${process.pid}.tmp`;
          fs.writeFileSync(temporary, JSON.stringify(cache, null, 2));
          fs.renameSync(temporary, cacheFile);
        } catch {}
        states[next] = "measured";
      } catch {
        states[next] = interrupted ? "pending" : "error";
        retryAfter[next] = interrupted ? 0 : Date.now() + 60000;
      } finally {
        if (states[next] === "measuring") states[next] = "pending";
        running = null;
        notify();
        // Reload the user's selected engine after releasing the benchmark worker.
        if (!closed) { try { Promise.resolve(onIdle()).catch(() => {}); } catch {} }
        const pending = ["cpu", "gpu"].some(device => available()[device] && status()[device].state !== "measured");
        if (!closed && pending) schedule(retryMs);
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
