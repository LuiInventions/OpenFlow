"use strict";

const METHOD = "repeated-worker-v4";
const DURATIONS = [10, 30, 60];
const REPEATS = 5;
const CPU_REPEATS = 3;
const MAX_BLOCKS = 3;
const TOLERANCE = 0.05;
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
}
const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) < 1e-6;
function summarize(blocks, repeats = REPEATS) {
  if (![CPU_REPEATS, REPEATS].includes(repeats)) throw new Error("Invalid speed repetitions");
  if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > MAX_BLOCKS) throw new Error("Invalid speed blocks");
  const summaries = blocks.map(block => {
    if (block.samples?.length !== DURATIONS.length * repeats) throw new Error("Incomplete speed block");
    return DURATIONS.map(durationSeconds => {
      const samples = block.samples.filter(s => s.durationSeconds === durationSeconds);
      if (samples.length !== repeats || samples.some(s => !Number.isFinite(s.elapsedMs) || s.elapsedMs <= 0 || !near(s.speedX, durationSeconds * 1000 / s.elapsedMs))) throw new Error("Invalid speed sample");
      const speedX = median(samples.map(s => s.speedX));
      return { speedX, mad: median(samples.map(s => Math.abs(s.speedX - speedX))) / speedX };
    });
  });
  const last = summaries.slice(-2);
  const spreadPercent = 100 * Math.max(...last.flat().map(s => s.mad));
  const blockChangePercent = last.length < 2 ? null : 100 * Math.max(...DURATIONS.map((_, i) => Math.abs(last[0][i].speedX - last[1][i].speedX) / median([last[0][i].speedX, last[1][i].speedX])));
  const samples = DURATIONS.map(durationSeconds => {
    const values = blocks.slice(-2).flatMap(b => b.samples).filter(s => s.durationSeconds === durationSeconds).map(s => s.speedX);
    const speedX = median(values);
    return { durationSeconds, speedX, elapsedMs: durationSeconds * 1000 / speedX, count: values.length };
  });
  return { method: METHOD, repeats, blocks, samples, speedX: median(samples.map(s => s.speedX)),
    stable: last.length === 2 && spreadPercent <= TOLERANCE * 100 && blockChangePercent <= TOLERANCE * 100,
    spreadPercent, blockChangePercent };
}
function validResult(result) {
  if (result?.method !== METHOD || result.blocks?.length < 2 || (!result.stable && result.blocks?.length !== MAX_BLOCKS)) return false;
  try {
    const expected = summarize(result.blocks, result.repeats);
    if (result.repeats !== expected.repeats) return false;
    return result.stable === expected.stable && near(result.speedX, expected.speedX) && near(result.spreadPercent, expected.spreadPercent)
      && (result.blockChangePercent === null ? expected.blockChangePercent === null : near(result.blockChangePercent, expected.blockChangePercent))
      && result.samples?.length === 3 && result.samples.every((s, i) => s.durationSeconds === expected.samples[i].durationSeconds && s.count === expected.samples[i].count && near(s.speedX, expected.samples[i].speedX) && near(s.elapsedMs, expected.samples[i].elapsedMs));
  } catch { return false; }
}
module.exports = { METHOD, DURATIONS, REPEATS, CPU_REPEATS, MAX_BLOCKS, TOLERANCE, median, summarize, validResult };
