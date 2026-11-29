"use strict";

// A separate process releases every native allocation when the device changes.
let recognizer;
let pauseMeasurement;
const { performance } = require("node:perf_hooks");
process.on("message", async message => {
  try {
    if (message.type === "load") {
      if (message.nativePath) {
        const addonPath = require.resolve("sherpa-onnx-node/addon.js");
        require.cache[addonPath] = { id: addonPath, filename: addonPath, loaded: true, exports: require(message.nativePath) };
      }
      const sherpa = require("sherpa-onnx-node");
      recognizer = await sherpa.OfflineRecognizer.createAsync(message.config);
      // Exercise the kernels before reporting success (also detects unsupported GPUs).
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples: new Float32Array(16000), sampleRate: 16000 });
      await recognizer.decodeAsync(stream);
      process.send({ id: message.id, ready: true });
    } else if (message.type === "pause-measurement") {
      pauseMeasurement?.();
      process.send({ id: message.id, paused: true });
    } else if (message.type === "transcribe") {
      const bytes = Buffer.from(message.samples, "base64");
      const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
      const iterations = message.benchmark ? message.iterations ?? 1 : 1;
      if (!Number.isInteger(iterations) || iterations < 1 || iterations > 32) throw new Error("Invalid benchmark repetitions");
      const cpuStart = message.benchmark ? process.cpuUsage?.() : undefined;
      const start = message.benchmark ? performance.now() : null;
      const measuring = message.benchmark || message.benchmarkWarmup;
      let paused = false;
      if (measuring) pauseMeasurement = () => { paused = true; };
      let result;
      try {
        for (let i = 0; i < iterations; i++) {
          const stream = recognizer.createStream();
          stream.acceptWaveform({ samples, sampleRate: message.sampleRate });
          result = await recognizer.decodeAsync(stream);
          if (paused) throw new Error("Speed check paused");
        }
      } finally {
        if (measuring) pauseMeasurement = undefined;
      }
      const totalElapsedMs = message.benchmark ? performance.now() - start : undefined;
      const cpu = cpuStart ? process.cpuUsage(cpuStart) : undefined;
      process.send({ id: message.id, result: message.benchmark ? { elapsedMs: totalElapsedMs / iterations, totalElapsedMs, iterations, cpuMs: cpu ? (cpu.user + cpu.system) / 1000 / iterations : undefined } : { text: result.text || "", language: result.lang || "" } });
    }
  } catch (error) {
    process.send({ id: message.id, error: error.message || String(error) });
  }
});
process.on("disconnect", () => process.exit(0));
