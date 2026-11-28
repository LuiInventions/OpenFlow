# OpenFlow 1.5.52 validation

Based on published v1.5.51, cloned into a fresh working directory from GitHub.

- Installed CPU and GPU models automatically run a background speed check after
  startup for every new app version, and after a model is installed later.
- Three bundled original synthesized speech files contain exactly 10, 30 and 60
  seconds of 16 kHz mono PCM. A speech warm-up and model loading are untimed. Each
  sample measures the production worker round-trip; the median of its three
  throughput ratios is displayed under Parakeet Models and in device-specific
  model Info. Speech content and transcripts never enter normal dictation flows.
- Results persist per app version/model/hardware identity. Missing, invalid or
  outdated results retain an indicative CPU 5-35x / GPU 50-100x reference span.
  These spans are not universal limits. Capturing speech or switching devices
  preempts the worker, discards partial timings and retries while idle.
- Benchmark workers have below-normal CPU priority. The previous recognizer is
  unloaded before measuring, so the benchmark never duplicates its GPU model
  allocation. It restores the selected speech engine afterward and never changes
  the saved CPU/GPU choice. Setup does not start an implicit model download.
- WER references are 5.065% Parakeet base-model and 3.610% gpt-transcribe, over six
  common Open ASR language-level scores. Info displays 5.1% / 3.6% WER and 95% /
  96% rounded `100 - WER` reference scores with explanatory tooltips. CPU/GPU
  benchmarks measure speed only. Model/card updates retain unsaved settings input.
- Dark controls remain white and Light controls black; the original Parakeet
  description and hidden Dictation/Settings outer scrollbars are retained.

151 unit tests pass, including median calculation, exact fixtures/checksums,
cache reuse, version/hardware invalidation, absent-model deferral, later GPU
availability, cancellation, invalid caches, UI observer failures and native-worker
cleanup. Existing settings, GPU and dictation/key checks pass. The new
verify:benchmark runs the production startup timer, scheduler, persistence,
settings IPC and renderer with simulated hardware, covering automatic start with
no dictation, interrupted checks, both completed medians, later GPU installation,
no history side effects and live updates without overwriting unsaved input.
Measured Light/Dark layouts were inspected at 820/720 widths. The Windows release
workflow also runs this integration check.

Actual inference was checked with the pinned, hash-verified CPU INT8 model and
GPU FP32 model/runtime. The three CPU ratios were 7.549x, 6.515x and 5.286x,
median 6.515x. On the GTX 1080 the ratios were 66.456x, 74.844x and 76.183x,
median 74.844x. This used an isolated benchmark cache and read-only paths to
existing model/runtime files, without recording audio or using any API key.
These local sample results are not bundled as other users' performance values.

The Windows workflow performs a clean dependency install and verifies packaged
sources, all audio fixture bytes, both installers, update metadata and checksums.
The release retains the same five asset types as v1.5.51.
