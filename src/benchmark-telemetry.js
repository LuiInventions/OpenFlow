"use strict";
const os = require("node:os"), path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
function cpuTimes() {
  try { return os.cpus().reduce((sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 }); } catch { return null; }
}
function cpuUsage(before, after) {
  if (!before || !after) return null;
  const total = after.total - before.total;
  return total > 0 ? Math.max(0, Math.min(100, (1 - (after.idle - before.idle) / total) * 100)) : null;
}
async function gpuTelemetry(device, signal) {
  if (!device || process.platform !== "win32") return null;
  try {
    const candidates = [path.join(process.env.SystemRoot || "C:\\Windows", "System32", "nvidia-smi.exe")];
    if (process.env.ProgramW6432) candidates.push(path.join(process.env.ProgramW6432, "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe"));
    for (const executable of candidates) {
      if (signal?.aborted) return null;
      try {
        const { stdout } = await run(executable, ["--query-gpu=utilization.gpu,temperature.gpu,clocks.sm,power.draw,power.limit,pstate", "--format=csv,noheader,nounits", `--id=${device.uuid || device.index || 0}`], { windowsHide: true, timeout: 3000, signal });
        const fields = stdout.trim().split(",").map(s => s.trim());
        const number = i => fields[i] && Number.isFinite(Number(fields[i])) ? Number(fields[i]) : null;
        return { utilizationPercent: number(0), temperatureC: number(1), clockMhz: number(2), powerW: number(3), powerLimitW: number(4), pstate: fields[5] || null };
      } catch {}
    }
  } catch {}
  return null;
}
module.exports = { cpuTimes, cpuUsage, gpuTelemetry };
