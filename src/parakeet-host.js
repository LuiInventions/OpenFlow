"use strict";
const { fork } = require("node:child_process");
const path = require("node:path");
const os = require("node:os");
const { createBenchmarkControl } = require("./benchmark-control");

function createHost(config, nativePath, deviceId, options = {}) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  delete env.NODE_OPTIONS;
  if (nativePath) {
    env.PATH = `${path.dirname(nativePath)};${env.PATH || ""}`;
    env.CUDA_VISIBLE_DEVICES = String(deviceId ?? 0);
  }
  const child = fork(path.join(__dirname, "parakeet-worker.js"), [], { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  // Construction can fail before the normal lifecycle listeners are installed.
  child.on("error", () => {});
  let control, paused = false, nativeStarted = false, stopping;
  if (options.benchmarkOnly) {
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
      if (process.platform === "win32") control = createBenchmarkControl(child.pid);
    }
    catch (error) { child.kill(); throw error; }
  }
  const pending = new Map();
  let nextId = 0;
  let failure = "";
  let ended = false;
  let diagnostics = "";
  const rejectAll = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.stderr.on("data", data => {
    diagnostics = (diagnostics + data).slice(-12000);
    if (nativePath && /fallback to\s+cpu/i.test(diagnostics)) {
      failure = "GPU acceleration could not start. The CPU remains selected. Please check your graphics driver.";
      child.kill();
    }
  });
  child.on("message", message => {
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id); clearTimeout(item.timer);
    if (message.error || failure) item.reject(new Error(failure || message.error));
    else item.resolve(message.result || message);
  });
  child.on("error", error => { ended = true; failure = error.message; rejectAll(error); });
  child.on("exit", code => {
    ended = true;
    failure ||= `The speech engine stopped${code ? ` (${code})` : ""}. Please try again or select CPU.`;
    rejectAll(new Error(failure));
  });
  function request(message) {
    if (failure || !child.connected) return Promise.reject(new Error(failure || "Speech engine is stopped."));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      // Paused benchmark requests remain owned by the job until resume/cancel.
      const timer = options.benchmarkOnly || message.benchmark ? null : setTimeout(() => { pending.delete(id); reject(new Error("The speech engine took too long. Please try again.")); child.kill(); }, 180000);
      pending.set(id, { resolve, reject, timer });
      child.send({ ...message, id }, error => { if (error) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
  }
  async function setBenchmarkPaused(value) {
    paused = Boolean(value);
    if (child.connected) child.send({ type: "benchmark.activity", paused }, () => {});
    // Controller compilation happens before any native benchmark work. A live
    // dictation must not wait for that initialization just to pause an idle child.
    if (control && nativeStarted) await control.setPaused(paused);
  }
  return {
    ready: async () => {
      // Prime the controller protocol before native work starts, so the first
      // dictation pause does not pay PowerShell's JSON/JIT initialization cost.
      if (control) {
        await control.ready;
        for (;;) {
          const desired = paused;
          await control.setPaused(desired);
          if (desired === paused) break;
        }
      }
      nativeStarted = true;
      return request({ type: "load", config, nativePath });
    },
    isRunning: () => !ended && !failure && child.connected,
    transcribe: (samples, sampleRate) => request({ type: "transcribe", samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64"), sampleRate }),
    warmup: (samples, sampleRate) => request({ type: "transcribe", benchmark: true, iterations: 1, samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64"), sampleRate }),
    measure: (samples, sampleRate, iterations = 1) => request({ type: "transcribe", benchmark: true, iterations, samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64"), sampleRate }),
    setBenchmarkPaused,
    stop: () => stopping ||= (async () => {
      try { if (control) await control.close(); }
      finally { await new Promise(resolve => { if (ended) return resolve(); child.once("exit", resolve); child.kill(); }); }
    })(),
  };
}
module.exports = { createHost };
