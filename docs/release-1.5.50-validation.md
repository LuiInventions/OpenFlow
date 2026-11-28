# OpenFlow 1.5.50 validation

Based on published v1.5.48, cloned into a fresh directory from GitHub.

- Light mode uses soft, nearly white neutrals across application windows,
  replacing the warmer cream palette. White surfaces and subtle borders retain
  separation without a harsh background.
- The Parakeet CPU/GPU selector has a black track and white thumb in both
  positions in Light and Dark, including its unavailable state.
- Text model and Input device dropdown triggers and expanded lists are black
  with white text in both themes. Highlighted options remain distinguishable.
- Parakeet Models retains its heading and restores the original description:
  Run the Parakeet model on your CPU or GPU.
- Dictation and Settings retain their hidden outer scrollbars and scrolling.

139 unit tests pass. Existing settings layout/control, GPU IPC/renderer,
dictation/key and note-format checks pass locally. GPU appearance assertions
now expect the requested black track. An isolated renderer inspection confirms
black tracks/white thumbs in all four theme/device combinations, black dropdown
triggers and expanded menus in both themes, and the restored description.
Screenshots were visually inspected, including expanded Light-mode menus.
The key integration check now waits for the restored controls after a simulated
persistence failure. This removes a CI race between clearing the busy flag and
the subsequent snapshot/render; its error-recovery assertions remain intact.

Local Electron checks use existing dependencies and --no-sandbox in the managed
Windows environment. The release workflow performs a fresh npm ci, repeats its
required checks, builds both installers and validates packaged files, update
metadata and checksums. The release retains the same five-file asset set.

