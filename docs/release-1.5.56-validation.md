# OpenFlow 1.5.56 validation

Based on published v1.5.55, cloned into a fresh working directory from GitHub.

## Measurement behavior

- Starts at app startup and model-download completion with a zero-delay scheduled
  check. No system-load threshold or quiet-period waiting is used. Only OpenFlow
  recording, loading, downloads and device changes defer use of the shared engine.
- Uses the same worker process priority as dictation. Each 10/30/60-second fixture
  is hash/duration checked, decoded once and warmed before timed measurements.
- Five repetitions per duration per block, rotating duration order. At least two
  blocks (30 timed samples), at most three (45). The final per-duration medians
  use the last two blocks, then their median is the displayed throughput.
- A verified result needs <=5% relative median absolute deviation within each
  retained block/duration and <=5% change between its two block medians for every
  duration. A third block may establish a later consistent pair. This does not
  promise identical performance under different power, thermal or load conditions.
- Fast GPU calls average sequential native repetitions over an untimed-pilot
  calibrated two-second target window, capped at 32 repetitions. Each recognition
  uses a fresh stream. CPU uses one recognition per sample. No native executions
  overlap. GPU windows still feed the same per-length median/stability test.
- Timing is inside the worker around stream creation, waveform acceptance and
  native decode. IPC round-trip timing and process CPU time are recorded separately.
  Loading, warm-up, file I/O and optional telemetry probes are excluded.
- All raw blocks, timestamps, block CPU utilization and available NVIDIA clocks,
  temperature, utilization, power and power limits are retained locally. Telemetry
  is diagnostic only, cancellation-aware and allowed to fail without losing timing.
- Inconsistent measurements remain provisional and get at most one later automatic
  retry in that app session. Previous verified values for matching hardware/model/
  method remain visible with an explanation. Repeatedly confirmed slowdowns are
  accepted. Old single-pass measurements cannot count as verified under this method.
- Scheduled recognizer warm-up cannot cancel the immediately started benchmark.
  User recordings, voice sessions and device switches still cancel and discard
  partial work. One model allocation at a time; selected device restored afterward.

## Automated validation

158 unit tests pass. Coverage includes repeated medians, between-block drift,
within-block noise, isolated stalls, incomplete/corrupt results, bounded retries,
version/hardware invalidation, confirmed-value preservation, genuine slowdowns,
worker-side timing, native GPU averaging, priority, exact audio fixtures and
cancellation during optional NVIDIA probing.

Settings/control, GPU, dictation/key and benchmark integration checks pass. The
benchmark check exercises the production startup scheduler, IPC and renderer,
including immediate startup without dictation, interruption/retry, later GPU
installation, live number/bar updates, provisional/previous verified displays,
preserved unsaved input/history/device state and the scheduled engine-start guard.
Light/Dark layouts and GPU requirements tooltip remain checked at 820/720 widths.

## Real hardware validation

Read-only paths to existing CPU INT8 and GPU FP32 model/runtime files were used;
no microphone or API request and no installed-app settings/cache were modified.
Unstable results were correctly rejected as verified during development. CPU:
first candidate 6.939x (provisional), second 7.055x (verified). The verified CPU
used three blocks, with 4.363% maximum retained relative MAD and 3.027% maximum
cross-block drift. Overall CPU medians differed by about 1.65% between sessions.
GPU refinement moved from isolated short calls to two-second native windows;
final GPU session results are recorded below.

The release retains the same five asset types as v1.5.55. Windows CI also runs
all checks, builds both installers and verifies packaged source/audio files,
update metadata and SHA checksums.

Final GPU: 92.451x and 91.007x, both verified;
1.575% relative difference between sessions. Their maximum retained
relative MADs were 4.834% / 3.604%; cross-block drifts were
3.209% / 1.836%. Both kept the unchanged 5% threshold.
Actual-result persistence was also checked through the production coordinator:
provisional CPU -> verified CPU/GPU -> cache reuse -> version recheck retaining
the prior verified CPU when a candidate is inconsistent. GPU CPU-time, repetition
counts and round-trip/native timing consistency were verified on all samples.
