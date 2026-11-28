# OpenFlow 1.5.51 validation

Based on published v1.5.50, cloned from GitHub into a fresh directory.

- The Parakeet CPU/GPU selector restores its white track and dark thumb in
  Dark mode in both positions. Light mode retains the black track/white thumb.
- Text model and Input device dropdowns are white with dark text in Dark mode,
  including their expanded lists. Hovered/highlighted options remain visible.
- The black Light-mode dropdowns, very bright Light palette, original Parakeet
  description and hidden Dictation/Settings outer scrollbars are retained.

139 unit tests pass. Settings layout/control, GPU renderer/production IPC and
dictation/key integration checks pass locally. Existing GPU assertions now
expect the white Dark-mode track and continue to require black in Light mode.
Isolated renderer inspection confirms the track/thumb colors for all four
theme/device combinations and both dropdowns, closed and expanded, in each
theme. Expanded Dark-mode menus were visually inspected.

Local Electron verification uses existing dependencies and --no-sandbox in the
managed environment. The Windows release workflow performs a fresh npm ci,
repeats its required tests, builds web and full installers, verifies packaged
sources and prepares update metadata and checksums. Assets retain the same
five-file schema as v1.5.50.
