# Local Parakeet GPU processing

Settings → Notes & Dictation → Parakeet processing selects CPU or GPU. Every
manual switch requires OK. On first GPU activation, OK performs hardware detection;
the next dialog lists the engine, NVIDIA libraries, FP32 model and download size.
Install downloads and verifies them, loads the model, and saves GPU only after a
successful inference warm-up. Interrupted setup retains completed and partial downloads.

NVIDIA Windows x64 GPUs with at least 4 GB VRAM are supported. Unrecognized
architectures, missing drivers and insufficient memory leave GPU disabled and
explain why. Hardware is checked at startup and again before GPU setup. Multiple adapters
are ranked by VRAM and addressed by UUID in the worker's CUDA_VISIBLE_DEVICES.

## Pinned packages

- sherpa-onnx and its Node native addon: **1.13.4**, pinned together. The latest
  1.13.8 Windows release no longer contains the CUDA 11 legacy archive.
- Maxwell/Pascal/Volta: CUDA 11.8, cuDNN 8.9.5, ONNX Runtime 1.17.1.
  Conservative Windows driver floor: 522.06.
- Turing/Ampere/Ada/Hopper/Blackwell: CUDA 12.8 Update 1 runtime, cuDNN 9.8,
  ONNX Runtime 1.24.4. Conservative Windows driver floor: 572.61.
- GPU model: FP32 Parakeet TDT 0.6B v3, including encoder.weights. Hugging Face
  revision `5fcc0122fe87e8365e339e467af90c67b746218f`, CC BY 4.0,
  NVIDIA original model, ONNX conversion by csukuangfj. CPU retains the existing
  INT8 model. GPU setup does not require Python, PyTorch or a system CUDA toolkit.

Exact HTTPS URLs, lengths and SHA-256 digests are committed in `src/gpu.js` and
`src/gpu-packages.json`. Runtime libraries come from NVIDIA's Windows wheels on
PyPI; Windows tar extracts the archives directly. cuBLAS, cuFFT, cuRAND, CUDA
runtime and cuDNN are installed privately under the OpenFlow profile. Archive
licenses are retained. Setup requires 10 GB free space for downloads and extraction.

Downloads run with at most two transfers concurrently. Extraction is serialized,
limited to runtime DLLs and licenses, and skips cuDNN 8 training components. Verified
component receipts let interrupted setup reuse already extracted libraries. Setup
shows each active file's name, purpose, downloaded size and progress, including
concurrent transfers, verification and extraction. The download heading stays
stable across parallel transfers, with a smoothed estimate of remaining download
time beside it. Transfer samples exclude cached/resumed bytes; estimates update
at most every five seconds after initial sampling and disappear when stalled or
installing/loading. Download rows update in place. Progress dialogs end below
their active file boxes, without a pause action or dictation reminder. Optional runtime files remain
outside the app/setup.

Settings and Parakeet Info show automatic measurements for this PC. Every new
app version starts checking installed CPU/GPU models immediately, and a completed
model download queues the check without waiting for low system load. Active
OpenFlow recordings, model loading and device changes still take priority.

The measurement uses the same model/configuration as dictation. Dedicated
benchmark workers have low CPU and memory priority. The foreground dictation
worker stays loaded; a GPU benchmark reuses it when GPU dictation is selected,
avoiding a second GPU model allocation. An additional worker is deferred when
available RAM would leave insufficient headroom. Each
10, 30 and 60 second speech fixture is timed in rotating order. CPU uses one
untimed 10-second warm-up and three repetitions per length in each block; GPU
warms every shape and uses five repetitions. Two consistent blocks provide six
CPU or ten GPU measurements per length. Each duration's median is computed
from the last two blocks, then the median of those three
medians becomes the displayed speed. Timing is inside the worker around stream
creation, waveform acceptance and native decode. IPC round-trip time is recorded
separately; model loading, file verification and warm-up are excluded. Fast GPU
calls average native repetitions over a target two-second timing window (up to
32 repetitions), calibrated by untimed pilots; each repetition creates a fresh
recognition stream. This reduces noise from very short individual GPU calls.

Both blocks must have per-length median absolute deviations within 5%, and their
medians must agree within 5% for every length. A third block can establish a
stable consecutive pair. Otherwise the value is explicitly provisional; a prior
verified result for matching hardware/model/method remains visible with an
explanation. Each installed device completes one run per app version and hardware
identity; provisional results are cached too, without a later automatic repeat.
Interrupted work can resume, and a newly installed GPU gets its own first run. Genuine
slowdowns are accepted when repeat measurements confirm them. This stability
criterion is not a guarantee across different power, temperature or load states.

The local speech-speed.json includes all raw samples/block summaries, optional
GPU clocks/temperature/power/utilization and block CPU utilization. These values
are diagnostic only, never used to postpone the first measurement. No transcript
is returned from benchmark requests or sent to history, notes, paste or an API.
No microphone recording is needed. Probes are outside the timed work. Recording
pauses the existing job rather than cancelling it: dedicated Windows benchmark
processes are suspended, while a shared GPU yields after its current five-second audio slice
and skips the remaining benchmark repetitions. Dictation then uses its warm
worker. After all capture and queued transcription work finishes, measurement
continues with the completed samples retained. An overlapped sample is retried
so paused wall time cannot corrupt its speed. Failed recording cleanup also
releases the pause.

Cache identity includes method revision, app version, CPU/threads, model files,
fixture revision and GPU/card/driver/runtime identity. Old single-pass results
cannot count as verified with this method. Matching verified same-version
results are reused; each new app version measures again. CPU/GPU jobs remain
sequential, release temporary workers and retain the warm selected engine.
Scheduled recognizer warm-up does not interrupt an active benchmark.

Until measured, CPU displays **approximately 5–35×** and GPU **50–100×**. These
are indicative reference spans, not universal hardware minima/maxima or caps.
CPU references include OpenFlow's earlier 5.9× sample and published ONNX CPU
results around 31–35×. CUDA references include 57.5× on T4, 91.4× on RTX and the
earlier local GTX 1080 sample. TensorRT/batched throughput is not used because
OpenFlow uses unbatched CUDA inference. Measured values may exceed the span.
- [ONNX CPU/CUDA benchmark methods and results](https://github.com/istupakov/onnx-asr/blob/main/docs/benchmarks.md)

GPT-Transcribe retains its separate 26× API reference; no API benchmark is run.
Accuracy references use six common Open ASR language scores (DE, FR, IT, ES, PT,
NL), median WER 5.065% for the Parakeet base-model entry and 3.610% for
gpt-transcribe. Info shows WER 5.1% / 3.6% and rounded `100 - WER` reference
scores 95% / 96%, with tooltips explaining their scope. These are not independent
CPU/GPU accuracy measurements or an all-language evaluation.
- [Open ASR Leaderboard](https://huggingface.co/spaces/hf-audio/open_asr_leaderboard)

Each recognizer lives in a child process, including CPU. A switch stops the old
process before loading the new one, releasing native RAM/VRAM. Active recordings
and pending speech sessions block a switch. Failed activation restores the
previous device. The host rejects sherpa's CPU-provider fallback and runs an actual
inference warm-up before reporting GPU ready. No universal performance multiplier
is promised. Unexpected GPU startup failure restores CPU with an explanation.

## Verification

- `npm test`: GPU selection, driver floors, malformed detection, UUID selection,
  pinned downloads, native-process shutdown and activation rollback.
- `npm run verify:gpu`: real renderer and production IPC with an isolated profile;
  disabled state, both confirmations, cancel, preview, install and download failure.
- Physical GTX 1080 (8 GB, driver 560.94): FP32 GPU inference and CPU return tested.
  Modern/Blackwell package choice is covered by tests; no physical modern GPU was
  available for inference testing. Evidence is in `.cache/gpu-verification/`.

## Upstream references checked 2026-11-28

- [sherpa Windows GPU build instructions](https://k2-fsa.github.io/sherpa/onnx/install/windows/build-cuda.html)
- [1.13.4 Windows build workflow and ONNX Runtime versions](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.4/.github/workflows/windows-x64-cuda.yaml)
- [sherpa release assets](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.4)
- [ONNX Runtime CUDA/cuDNN requirements](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html)
- [NVIDIA cuDNN 9.8 architecture/driver support](https://docs.nvidia.com/deeplearning/cudnn/backend/v9.8.0/reference/support-matrix.html)
- [NVIDIA CUDA release driver tables](https://docs.nvidia.com/cuda/archive/12.9.2/cuda-toolkit-release-notes/index.html)
- [Converted FP32 model and attribution](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3/tree/5fcc0122fe87e8365e339e467af90c67b746218f)

The suggested compute-capability cutoff alone does not prove compatibility.
Pinned ONNX Runtime, CUDA, cuDNN, driver versions and a real inference are all
checked. Pre-Turing cards deliberately retain the older runtime path.
