# OpenFlow 1.5.62 validation

Base: v1.5.61, c70080617befb970151014e48b8f9d14bbd1ccc8, in a fresh checkout.

## Compact model cards

Remove the permanently reserved GPT details area. The normal card uses its
original content height; only hover/focus on the info button reveals the larger
details view. The single independent info button and greyed disabled content
remain. CPU/GPU typography and the centered device switch are retained.

The existing layout check was run against both the original 1.5.60 checkout and
this checkout under identical conditions. All eight Light/Dark, 820/720 pixel,
installed/not-installed combinations have identical card heights, no overflow,
and the original 13-pixel gap below Multilingual. Normal ready cards at 820 pixels
are 98.59375 pixels tall. Settings/onboarding hover cycles still close on leave.

## Dictation and measurement ownership

The previous implementation stopped the foreground recognizer when starting a
benchmark, then cancelled that benchmark and cold-loaded dictation on capture.
Foreground capture now pauses and resumes the existing measurement job.

- Keep the foreground recognizer loaded and use it for live dictation.
- Dedicated CPU/alternate-device benchmark workers have idle CPU priority and
  very low Windows memory priority. A controller holds a handle to the owned
  child and suspends/resumes its threads, preserving the worker and checkpoints.
- Controller compilation/protocol initialization finishes before native benchmark
  work starts. Captures do not wait for that initialization while the benchmark
  child is still idle. Closing the controller resumes its child.
- When GPU dictation is selected, reuse the same GPU recognizer, preventing two
  large model allocations. A foreground request stops the repetition batch after
  its current native call, then runs on that recognizer. GPU inputs use five-second
  slices to keep individual native calls and their workspaces small. Timing sums
  every slice of each complete 10/30/60-second fixture, averaging repetitions.
- Keep all completed measurements. Retry only an overlapped sample; paused wall
  time and interleaved dictation cannot lower a recorded speed.
- Keep the foreground hold from key-down through audio packing, queued speech and
  finalization, including the gap after key-up. Capture IDs prevent old recordings
  from releasing a newer hold. Empty recordings, microphone failures, quick stops
  and failed speech sessions release their holds via explicit cleanup.
- Defer extra model allocations under low available RAM. Explicit device changes
  and application exit still cancel incompatible or shutting-down work.

Method revision repeated-worker-v4 identifies these timing/scheduling semantics.
The existing durations, repeat counts, medians, 5% stability checks and provisional
cache rules are retained. Windows memory priority follows the documented
[SetProcessInformation](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation)
background-page preference.

## Validation

171 unit tests pass, including real Windows suspend/resume, controller-startup
pause, controller close/worker cleanup, CPU checkpoint preservation, GPU model
reuse, GPU slice yielding, resource deferral and clean-result delivery races.
The settings, GPU, API-key and benchmark UI/IPC checks pass. Production IPC
verification covers CPU/GPU pause/resume without restarting, queued transcription
drain, recording cancellation, retained cache, and no synthetic history. The real
overlay lifecycle check covers successful/empty/failed/overlapping recordings,
finalization ordering, and microphone cleanup without recording actual audio.

A native-model test on the available GTX 1080 used the real installed model and a
three-second bundled speech clip. Warm GPU transcription took 64.8–86.4 ms before
measurement and 58.8–69.2 ms during the foreground pause. The same model worker
remained alive, its checkpoint count stayed fixed during capture and advanced
from 1 to 2 after resume, without reloading. This is one local comparison, not a
cross-hardware performance guarantee. CPU measurement correctly deferred under
the machine's low free RAM; native CPU process suspension and checkpoint logic
were tested independently. No microphone, API request, paste or real history was
used for the native model check.

Both NSIS installers, the extracted full payload and web archive, packaged source
bytes, update metadata, local checksums and remote digests are verified before
publication. The release retains the same five asset types as v1.5.61.
