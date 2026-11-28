"use strict";

// Estimate network time only. Cached/resumed bytes establish a baseline rather
// than inflating transfer speed, and parallel transfers share one rate window.
function createDownloadEstimate(now = Date.now) {
  const previousBytes = new Map();
  let windowAt = null, windowBytes = 0, rate = null, seconds = null, lastTransferAt = null;
  return {
    record(name, bytes, phase) {
      const previous = previousBytes.get(name);
      previousBytes.set(name, bytes);
      if (phase !== "downloading") return;
      const at = now();
      if (windowAt === null) windowAt = at;
      const delta = previous === undefined ? 0 : Math.max(0, bytes - previous);
      if (delta) { windowBytes += delta; lastTransferAt = at; }
    },
    remaining(bytes, downloading) {
      const at = now();
      if (!downloading || bytes <= 0) {
        windowAt = null; windowBytes = 0; seconds = null;
        return null;
      }
      if (windowAt === null || lastTransferAt === null || at - lastTransferAt > 10000) return null;
      const elapsed = at - windowAt;
      if (elapsed >= 5000 || (rate === null && elapsed >= 2000)) {
        const observedRate = windowBytes / (elapsed / 1000);
        rate = rate === null ? observedRate : rate * 0.75 + observedRate * 0.25;
        seconds = rate > 0 ? Math.ceil(bytes / rate) : null;
        windowAt = at; windowBytes = 0;
      }
      return seconds;
    },
  };
}

module.exports = { createDownloadEstimate };
