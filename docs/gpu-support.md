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

Settings and model Info use fixed benchmark references: CPU **5.9×**, GPU FP32
**95.5×**, GPT-Transcribe **26.0×** real time. CPU and API values are unchanged.
GPU is the median of the supplied sample ratios: `6 / 0.087`, `30 / 0.305`,
`60 / 0.628` = **95.54140127388536×**. GPU Info includes its speed bar, using the
existing scale and a 100% maximum. No individual performance benchmark runs on
users' machines and no speed cache is read or written. Actual hardware can differ.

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
