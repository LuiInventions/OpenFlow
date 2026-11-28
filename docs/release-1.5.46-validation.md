# OpenFlow 1.5.46 validation

Based on published v1.5.45. This release tightens the existing GPU setup and model
switch dialogs; it retains automatic GPU detection and optional runtime downloads.

- The progress heading no longer alternates between the names of parallel packages.
  It shows a stable Downloading label, with a semibold remaining-time estimate on
  the right. File names and individual progress remain in the download boxes.
- A shared transfer-rate estimator handles parallel downloads, excludes resumed
  and cached bytes, smooths rate changes, and updates its estimate no more than
  once every five seconds after initial sampling. No estimate is shown for model
  loading or component extraction. A stalled transfer returns to estimating.
- The dialog, progress bars and keyed file rows stay mounted across IPC updates;
  unchanged labels are not rewritten. Twenty alternating package events are
  checked for stable DOM identity and zero heading text mutations.
- The Pause installation button and Please wait until the model is ready before
  dictating reminder are removed. Download dialogs finish below the file boxes;
  model switches finish below the progress bar, without an empty action footer.
- CPU, GPU FP32 and GPT-Transcribe benchmark references are unchanged.

Local validation: 139 unit tests, GPU renderer/production IPC checks, and visual
inspection of active downloads in Light and Dark plus the compact model switch.
Checks retain confirmations in both directions, skip the preview for installed
components, and verify rollback after interrupted setup. Download-card bottom
spacing, ETA appearance and absence of the removed footer controls are asserted.

Release packaging uses the existing Windows GitHub Actions workflow and NSIS
configuration. Assets follow the five-file schema from v1.5.45: web installer,
offline installer, x64 application archive, latest.yml and SHA256SUMS.txt.
