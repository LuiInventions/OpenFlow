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

## Checks

- 161 unit tests pass. New cases cover validation before persistence, rejected
  drafts, previous-key preservation, write failures, and save/removal races.
- Production settings IPC, renderer, and persistence integration passes for
  HTTP 401, 403, 404, 429, and 503 responses. Drafts are absent from disk during
  checks and after failure. GPT and improvements remain disabled. Valid keys
  unlock the controls without restart. Legacy and subsequently rejected keys
  are deleted. Onboarding follows the same rules.
- Settings layout and dropdown interaction checks pass at 820 and 720 pixels
  in both themes. Both dropdown menus have black computed backgrounds and white
  text. Dark-mode screenshots were visually inspected.
- Existing GPU and automatic benchmark integration checks pass.

Provider checks use synthetic keys and mocked responses, isolated profiles, and
no real OpenAI requests. Local Electron checks use --no-sandbox in the managed
execution environment.

The standard NSIS web and full installer configurations are used. Packaged app
sources are compared byte-for-byte with the checkout. Installer payloads,
update metadata, and SHA-256 checksums are verified before publication. The
release asset names match v1.5.58 with the version changed to 1.5.59.
