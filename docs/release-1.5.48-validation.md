# OpenFlow 1.5.48 validation

Based on the published v1.5.47 tag (9b82ed30d406d26c399f10cd3bbf186551c93030),
cloned from GitHub into a fresh working directory.

- Renamed the CPU/GPU settings row from Parakeet processing to Parakeet Models.
- The short description shows both model sizes on one line:
  CPU: 640 MB · GPU: 2.4 GB.
- Preparation retains its busy indication. The sizes describe
  the model downloads, consistent with the existing model detail cards.
- Dictation and Settings hide the outer scrollbar while preserving native
  wheel, touchpad and keyboard scrolling. The rule is scoped to those two views.

Local validation: 139 unit tests pass. Existing settings layout and controls,
GPU renderer/production IPC, and dictation/key integration checks all pass.
Settings are checked in Light and Dark at 820 and 720 pixel widths. The GPU
settings screenshot was visually inspected for the heading and single-line copy.
An additional renderer inspection at 720 pixels in Light and Dark confirms an
18-pixel single-line model description, scrollbar-width none in Dictation and
Settings, overflow-y auto and successful native scrolling in both views.
Local Electron checks use --no-sandbox for this restricted execution environment.
Dependency installation encountered Windows EPERM errors locally; local checks
use existing dependencies whose package lock entries match this release exactly.
The Windows GitHub Actions workflow performs a fresh npm ci, repeats the checks,
builds both installers, verifies packaged sources, update metadata and checksums,
and produces the same five asset types as v1.5.47.
