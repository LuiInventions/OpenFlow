"use strict";

// A separate process releases every native allocation when the device changes.
let recognizer;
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
    } else if (message.type === "transcribe") {
      const bytes = Buffer.from(message.samples, "base64");
      const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: message.sampleRate });
      const result = await recognizer.decodeAsync(stream);
      process.send({ id: message.id, result: { text: result.text || "", language: result.lang || "" } });
    }
  } catch (error) {
    process.send({ id: message.id, error: error.message || String(error) });
  }
});
process.on("disconnect", () => process.exit(0));
