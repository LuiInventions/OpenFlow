# OpenFlow 1.5.45 GPU release validation

Base: published OpenFlow `v1.5.44`, commit
`7baaa29e79e06f4e9efd86feb6462b897a865d5f`.
Release version: `1.5.45`.

- Parakeet processing is one compact row, with a model-only description and CPU/GPU
  switch. Hardware details stay in the setup preview. The recheck button is removed.
- GPU info shows Speed (GPU) and its bar at a fixed **95.5×** reference. This is the
  median of the supplied FP32 ratios (6/.087, 30/.305, 60/.628). CPU **5.9×** and
  GPT-Transcribe **26.0×** remain unchanged. CPU/GPU references also appear below
  the processing description. Individual speed benchmarks and performance cache
  access have been removed; the existing untimed readiness inference is retained.
- Already-installed GPU components switch immediately after OK, without displaying
  the download/file preview. First installation still requires its preview and Install.
- The CPU/GPU selector has the same white appearance in both positions. GPU dialogs
  keep mouse-wheel scrolling but hide their scrollbars and the background scrollbar.
- Optional GPU setup uses at most two simultaneous downloads, serializes extraction,
  extracts runtime DLLs and licenses only, moves DLLs instead of copying them again,
  and reuses verified component receipts after interruptions. cuDNN 8 training DLLs
  are excluded. No GPU binaries or FP32 weights are added to the application/setup.
- Installation lists active filenames, readable package names, per-file size and
  progress alongside total progress. Both concurrent transfers stay visible, and
  checking, verifying, retrying and extracting have their own status text.
- On the test GTX 1080 the inference-only runtime used 2055 MiB versus 2350 MiB
  previously. Fresh extraction from cached archives took 118.8 seconds under test
  load; retrying with component receipts took 9.7 seconds. These exclude network time.

Verification: 135 passing unit tests; eight existing model layouts; four settings
layouts including keyboard/mouse controls and microphone hotplug. GPU UI/IPC tests
cover compactness, both confirmations, cancel, preview, installation failure, GPU
info and its speed bar, fixed references despite incoming measurement metadata,
unchanged unsaved settings input, active parallel download filenames and progress,
immediate switching when already installed, constant switch
color, and scrolling in a compact-height dialog without visible scrollbars.
Real inference with the optimized runtime (without training DLLs) and a return to
CPU passed. The new NSIS setup payload is extracted and compared byte for byte.

The installer is the existing electron-builder NSIS target using `build/local.cjs`
and `build/installer.nsh`, as in OpenFlow's GitHub release workflow. The temporary
Inno setup has been removed. After a successful NSIS install, its registration is
retired if it points to this same application folder.

`node scripts/build-setup.cjs --web` builds the web installer and external package;
`node scripts/build-setup.cjs --prepackaged=release/win-unpacked` reuses that payload
for the offline installer. Both build locally with the official electron-builder
NSIS bundle 2.0.4 (NSIS 3.13), pinned by SHA-256. The legacy compiler cannot run in
this managed Windows environment. electron-builder's own uninstaller reader is used
at build time instead of executing the temporary 32-bit writer; its PE section
handling is extended for the official MinGW stub. This adapter is not packaged.
The actual installer and its wizard remain NSIS and retain OpenFlow's configuration.

- [OpenFlow release workflow](https://github.com/LuiInventions/OpenFlow/blob/v1.5.44/.github/workflows/release-build.yml)
- [electron-builder NSIS](https://www.electron.build/nsis/)
- [Official compiler bundle](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis%402.0.4)

The release keeps the five-file schema from v1.5.44: web installer, offline
`-local.exe` installer, x64 NSIS archive, `latest.yml` and `SHA256SUMS.txt`.
`scripts/prepare-release.cjs` validates update metadata and generates checksums.

Evidence: `.cache/gpu-verification/`, `.cache/setup-verification/nsis-result.json`,
`.cache/unit-tests-release.log`, `.cache/ui-release.log`, `.cache/nsis-web-release.log`.
