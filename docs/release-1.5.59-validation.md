# OpenFlow 1.5.59 validation

Base: the GitHub v1.5.58 tag, commit d39ec777363e9a85446e84e3b6a07291d8a73476,
cloned into a fresh OpenFlow-1.5.59-clean directory. All five v1.5.58 release
assets were downloaded and their SHA-256 hashes matched the published sums.

## Changes

- Verify new API keys in memory before writing api-key.bin. Rejected or
  unavailable checks return a visible error and leave the field editable.
- Require a verified working key for GPT-Transcribe in the renderer and settings
  IPC. Improve Notes and Improve Dictation retain the same verified-key gate.
- Apply the save behavior during onboarding. Remove previously stored keys when
  verification or a later model request rejects them.
- Render both settings dropdown triggers and menus black with white text in
  Dark mode, with a distinct highlighted option.
- Cache completed provisional CPU/GPU benchmarks as well as stable results.
  Remove the delayed second run after an unstable result. Interrupted work can
  resume; each newly available device still receives its own benchmark.
- Shorten CPU warm-up to the 10-second fixture and use three repetitions per
  length per block. All 10/30/60-second fixtures, rotating order, robust medians,
  two consistent blocks, a conditional third block, and the 5% stability target
  are retained. Stable CPU workload drops from 1,100 to 610 seconds of processed
  audio, about 45% less, before model-loading overhead. GPU timing is unchanged.
- Show three subtly staggered dots beside Measuring in CPU/GPU rows and model
  Info. Each dot lifts two pixels; reduced-motion preferences disable movement.

## Checks

- 164 unit tests pass. New cases cover validation before persistence, rejected
  drafts, previous-key preservation, write failures, and save/removal races.
  Benchmark regressions cover cached provisional CPU/GPU results across restarts,
  reduced CPU work, isolated outliers, drift, and within-block noise.
- Production settings IPC, renderer, and persistence integration passes for
  HTTP 401, 403, 404, 429, and 503 responses. Drafts are absent from disk during
  checks and after failure. GPT and improvements remain disabled. Valid keys
  unlock the controls without restart. Legacy and subsequently rejected keys
  are deleted. Onboarding follows the same rules.
- Settings layout and dropdown interaction checks pass at 820 and 720 pixels
  in both themes. Both dropdown menus have black computed backgrounds and white
  text. Dark-mode screenshots were visually inspected.
- Existing GPU and automatic benchmark integration checks pass. Benchmark UI
  checks cover all three animated dots, stagger delays, actual two-pixel motion
  for CPU and GPU, and reduced-motion behavior.
- A sequential native CPU comparison using the installed Parakeet model took
  172.60 seconds with the v1.5.58 benchmark worker and 95.13 seconds with the
  shortened worker (44.9% shorter). Both completed with two stable blocks;
  measured speed was 7.232x versus 7.129x, a 1.4% difference. This is one local
  comparison, not a cross-hardware runtime guarantee. No microphone or API was
  used and the installed model files were only read.

Provider checks use synthetic keys and mocked responses, isolated profiles, and
no real OpenAI requests. Local Electron checks use --no-sandbox in the managed
execution environment.

The standard NSIS web and full installer configurations are used. Packaged app
sources are compared byte-for-byte with the checkout. Installer payloads,
update metadata, and SHA-256 checksums are verified before publication. The
release asset names match v1.5.58 with the version changed to 1.5.59.
