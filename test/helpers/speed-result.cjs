"use strict";
const { summarize } = require("../../src/benchmark-statistics");
function result(factors = [1, 1], repeats = 5) {
  return summarize(factors.map(factor => ({ samples: Array.from({ length: repeats }, () => [10, 30, 60].map((durationSeconds, i) => {
    const elapsedMs = [1000, 2000, 10000][i] / factor;
    return { durationSeconds, elapsedMs, roundTripMs: elapsedMs + 10, speedX: durationSeconds * 1000 / elapsedMs };
  })).flat() })), repeats);
}
module.exports = { result };
