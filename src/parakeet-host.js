"use strict";
const { fork } = require("node:child_process");
const path = require("node:path");

function createHost(config, nativePath, deviceId) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  delete env.NODE_OPTIONS;
  if (nativePath) {
    env.PATH = `${path.dirname(nativePath)};${env.PATH || ""}`;
    env.CUDA_VISIBLE_DEVICES = String(deviceId ?? 0);
  }
  const child = fork(path.join(__dirname, "parakeet-worker.js"), [], { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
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
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("The speech engine took too long. Please try again.")); child.kill(); }, 180000);
      pending.set(id, { resolve, reject, timer });
      child.send({ ...message, id }, error => { if (error) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
  }
  return {
    ready: () => request({ type: "load", config, nativePath }),
    isRunning: () => !ended && !failure && child.connected,
    transcribe: (samples, sampleRate, benchmarkWarmup = false) => request({ type: "transcribe", benchmarkWarmup, samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64"), sampleRate }),
    measure: (samples, sampleRate, iterations = 1) => request({ type: "transcribe", benchmark: true, iterations, samples: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64"), sampleRate }),
    pauseMeasurement: () => request({ type: "pause-measurement" }),
    stop: () => new Promise(resolve => { if (ended) return resolve(); child.once("exit", resolve); child.kill(); }),
  };
}
module.exports = { createHost };
