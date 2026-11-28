# OpenFlow 1.5.47 validation

Based on published v1.5.46.

- Improve Dictation is available with Parakeet on CPU and GPU as well as
  gpt-transcribe, provided a working OpenAI key is saved. Compact and Polish use
  the selected text model. Speech recognition remains local with Parakeet.
- Removed STT-specific disabling from public settings, bubble configuration,
  settings saves, model-download completion and application startup. Changing
  speech engines or CPU/GPU devices retains the improvement preference.
- Saved API keys show a disabled Saved button and an accessible X removal button.
  The input is read-only until the saved key is removed. The actual saved key is
  never returned to the renderer. Clicking X deletes api-key.bin, clears the
  entry and allows a replacement. Missing-key restrictions apply immediately.
- Save Key or Enter explicitly saves a new key; blur no longer saves it.
  Empty, duplicate and concurrent saves are blocked. Save/remove failures retain
  the previous state and expose a retryable message without leaving controls busy.

139 unit tests pass. Existing settings layouts and controls and GPU IPC checks
pass. The new verify:dictation-key check uses production IPC, key persistence,
text completion, cleanup, commit/history and renderer code with a synthetic key,
mock provider responses and fake speech hardware. It verifies Compact and Polish
on both CPU and GPU, bubble availability, saved preferences, duplicate-save
prevention, removal from disk, replacement via Enter and key-write failure
recovery. It sends no network requests, captures no audio and does not paste into
the desktop. Saved-key views are inspected in Light/Dark at 820/720 widths.

The existing Windows release workflow also runs the new check. Release assets
retain the five-file schema: web installer, offline installer, x64 application
archive, latest.yml and SHA256SUMS.txt. Installer contents and remote checksums
are verified before publication.
