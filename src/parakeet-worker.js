"use strict";
let recognizer, benchmarkDecode = null, foregroundCount = 0, benchmarkPaused = false, activityEpoch = 0, benchmarkChunkSamples = 0;
const { performance } = require("node:perf_hooks");
const activeStreams = new Set();
async function decode(samples, sampleRate) {
  const stream = recognizer.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  activeStreams.add(stream);
  try { return await recognizer.decodeAsync(stream); }
  finally { activeStreams.delete(stream); }
}
process.on("message", async message => {
  try {
    if (message.type === "benchmark.activity") {
      benchmarkPaused = Boolean(message.paused);
      if (benchmarkPaused) activityEpoch++;
      return;
    }
    if (message.type === "load") {
      if (message.nativePath) {
        const addonPath = require.resolve("sherpa-onnx-node/addon.js");
        require.cache[addonPath] = { id: addonPath, filename: addonPath, loaded: true, exports: require(message.nativePath) };
      }
      const sherpa = require("sherpa-onnx-node");
      recognizer = await sherpa.OfflineRecognizer.createAsync(message.config);
      // Keep individual GPU calls short and their workspaces small. Foreground
      // speech never waits for a whole 60-second file or repetition batch.
      benchmarkChunkSamples = message.config?.modelConfig?.provider === "cuda" ? 5 * 16000 : 0;
      await decode(new Float32Array(16000), 16000);
      process.send({ id: message.id, ready: true });
    } else if (message.type === "transcribe") {
      const bytes = Buffer.from(message.samples, "base64");
      const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
      if (!message.benchmark) {
        foregroundCount++; activityEpoch++;
        try {
          // Reuse the resident GPU model. Yield after the current native call,
          // rather than making dictation wait for a full benchmark batch.
          await benchmarkDecode?.catch(() => {});
          const result = await decode(samples, message.sampleRate);
          process.send({ id: message.id, result: { text: result.text || "", language: result.lang || "" } });
        } finally { foregroundCount--; }
        return;
      }
      const iterations = message.iterations ?? 1;
      if (!Number.isInteger(iterations) || iterations < 1 || iterations > 32) throw new Error("Invalid benchmark repetitions");
      const epoch = activityEpoch;
      let elapsedMs = 0, cpuMs = 0;
      for (let i = 0; i < iterations; i++) {
        const chunkSize = benchmarkChunkSamples || samples.length;
        for (let offset = 0; offset < samples.length; offset += chunkSize) {
          if (benchmarkPaused || foregroundCount || epoch !== activityEpoch) {
            process.send({ id: message.id, result: { interrupted: true } }); return;
          }
          const cpuStart = process.cpuUsage?.(), start = performance.now();
          const work = decode(samples.subarray(offset, offset + chunkSize), message.sampleRate); benchmarkDecode = work;
          try { await work; } finally { if (benchmarkDecode === work) benchmarkDecode = null; }
          elapsedMs += performance.now() - start;
          const cpu = cpuStart ? process.cpuUsage(cpuStart) : undefined;
          if (cpu) cpuMs += (cpu.user + cpu.system) / 1000;
          if (benchmarkPaused || foregroundCount || epoch !== activityEpoch) {
            process.send({ id: message.id, result: { interrupted: true } }); return;
          }
          if (offset + chunkSize < samples.length || i + 1 < iterations) await new Promise(setImmediate);
        }
      }
      process.send({ id: message.id, result: { elapsedMs: elapsedMs / iterations, totalElapsedMs: elapsedMs, iterations, cpuMs: cpuMs / iterations } });
    }
  } catch (error) {
    process.send({ id: message.id, error: error.message || String(error) });
  }
});
process.on("disconnect", () => process.exit(0));
