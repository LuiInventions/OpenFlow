<p align="center">
  <a href="https://github.com/LuiInventions/OpenFlow">
    <img src="docs/banner.png" alt="OpenFlow — Local-first Voice Dictation & Notes for Windows. Leave a Star on GitHub!" width="100%">
  </a>
</p>

<p align="center">
  <a href="https://github.com/LuiInventions/OpenFlow/stargazers"><img src="https://img.shields.io/github/stars/LuiInventions/OpenFlow?style=for-the-badge&color=1a1a1a&labelColor=eeebe3" alt="GitHub Stars"></a>
  <a href="https://github.com/LuiInventions/OpenFlow/releases/latest"><img src="https://img.shields.io/github/v/release/LuiInventions/OpenFlow?style=for-the-badge&color=22863a&labelColor=eeebe3" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0--only-1a1a1a?style=for-the-badge&labelColor=eeebe3" alt="License GPL-3.0-only"></a>
</p>

**OpenFlow** is a fast, local-first voice dictation, quick notes, and screenshot dock for Windows. Choose the open-source **Parakeet v3** (`parakeet-tdt-0.6b-v3`) model for offline, zero-cost dictation, or start directly with your own **OpenAI API key** (`gpt-transcribe`) without downloading a speech model. All notes, dictation history, usage metrics, and settings stay locally on your PC.

The compact dark-black floating bubble rests at the bottom of your screen. Hold `Ctrl` + `Win`, speak naturally, and release: OpenFlow transcribes your voice and pastes the text directly into the focused input field—or automatically saves and opens it in the Notes editor when no text field is active.

---

<!-- Keep only the latest release notes here; older releases belong in GitHub Releases. -->
## New in 1.5.44

- **Clearer Models settings:** speech models sit directly above Notes & Dictation. Improve Notes, Improve Dictation and Text model use the same rounded cards as the Dictation controls. The OpenAI API Key field and Save Key sit below Text model, separated by a divider.
- **Choose an input device:** the new Input device dropdown under Dictation lists system microphones and the system default. Your selection is saved and used for dictation and voice notes. Device changes refresh the list; an unavailable selection is clearly marked.
- **Custom dropdowns:** Text model and Input device share clean app-styled menus, with keyboard navigation, type-to-select, and responsive placement. Both Light and Dark appearances are supported.

## Floating Bubble & Symbols

<p align="center">
  <img src="docs/bubble.png" alt="OpenFlow floating bubble on desktop and Edit Bubble Manage Elements customization panel." width="100%">
</p>

When idle, the floating bar collapses into a subtle, symmetrically clipped pure-black pill at the bottom of the screen. Moving your cursor into its immediate vicinity expands it to reveal your action icons, and moving away in any direction snaps it shut right away. In the Settings tab under **Manage Elements**, you can freely customize the bubble: remove unused icons, add them back, and drag symbols to reorder them live.

---

## New: Improve Dictation

Speak naturally, then choose how your words are pasted — directly from the floating bubble.

<p align="center">
  <img src="docs/compact-dictation.png" alt="OpenFlow Compact Dictation: floating bubble menu and a spoken request shortened while preserving its recipient and deadline." width="100%">
</p>

Hover over the arrow on the right of the bubble to open **Dictation settings**:

| Mode | What it does |
| :--- | :--- |
| **Original** | Paste without an extra AI rewrite. |
| **Polish dictation** | Fix grammar and smooth phrasing while preserving facts, tone, and language. |
| **Compact dictation** | Radically shorten wording. Remove fillers, pleasantries, and repetition while preserving meaning and details. |

---

## New: Commands — Run Your Scripts from the Bubble

<p align="center">
  <img src="docs/commands-overview.png" alt="OpenFlow Commands feature: create .bat, .ps1 or .cmd scripts in a 3-step wizard (choose type, name, edit) and run them directly from the floating bubble, with optional Administrator privileges (UAC prompt) when needed." width="100%">
</p>

The new **Commands** tab lets you create, search and manage your own Windows scripts (`.bat`, `.ps1`, `.cmd`). A 3-step wizard guides you through picking the script type, naming your command, and selecting a symbol from a curated 20-icon collection matching the desktop bubble style. Commands run without administrative prompts by default; scripts that require elevation can simply enable the **Run as administrator** toggle in the editor to request administrator rights (UAC prompt) when launched from the floating bubble or the app. Clicking any command's circular symbol lets you change its icon anytime in a clean picker interface. Bubble icons can be reordered in **Settings › Manage Elements**.

---

## New: Note Improvement — Improve with AI

Open **Improve** in a note. Pick **Polish**, **Shorten**, or **As a list**, or type a follow-up of up to ten words.

<p align="center">
  <img src="docs/note-improvement.png" alt="The Note Improvement panel: Polish, Shorten, and As a list, with a follow-up field." width="560">
</p>

The panel slides up under **Copy** and **Save**. **Note Improvement** improves the note you already have open with AI. While new suggestions are generated, each chip shows a small spinning circle. The note uses the same OpenAI API key as dictation and is sent only when you ask. The improved wording stays in the same note, and you can undo it.

---

## Application UI & Workspace Tabs

<p align="center">
  <img src="docs/app.png" alt="OpenFlow Desktop UI in the Usage tab showing the left sidebar with top-aligned tabs, bottom Settings tab, 30-day audio/cost/word metrics, and activity bar chart." width="100%">
</p>

OpenFlow features a warm, distraction-free two-column layout (`820 × 540`) combining a clean navigation sidebar on the left and a spacious workspace on the right:

| Workspace Tab | Features & Description |
| :--- | :--- |
| **Dictation** | Displays your active dictation shortcut (`Ctrl` + `Win` by default, or `Ctrl` + `Space`, `Ctrl` + `Alt`, or your own two-key shortcut), the latest transcription with a one-click **Copy** button, and your recent dictation history. |
| **Notes** | Lists all saved notes vertically in proportional, rounded cards with a clean trash icon on the right (asking for confirmation before deleting). Clicking any note—or the floating round pen-and-paper compose button in the bottom right—opens the minimalist note-bubble card over the entire Notes area (editable note title on top, no tabs, max 1 note open, with **`Back`**, **`Copy`**, and **`Save`** actions). Unsaved notes are never persisted unless you explicitly click **`Save`**, which saves your changes and returns to the Notes list. |
| **Commands** | Create, manage, and execute custom scripts (.bat, .ps1, .cmd). Includes a 3-step creation wizard (script type selection with branded logos, name validation, and 20-symbol icon picker), interactive circular icon badges with live symbol customization, search filter, standard non-elevated execution by default, and optional elevated execution (toggleable UAC Run as Administrator) directly from the floating desktop bubble or app. Seamlessly integrated into **Manage Elements** for custom bubble ordering. |
| **Usage** | Summarizes the last 30 days in the same three cards and bar chart. A dropdown at the top right opens **OpenAI STT** (recorded minutes, estimated API cost, spoken words), **Local Usage** (the same figures for Parakeet on this PC, at no API cost), or **Note & Dictation API** (note improvements plus Compact/Polish Dictation, processed words, estimated API cost, and tokens). |
| **Settings** | • **Models**: Switch anytime between **Parakeet v3 (Open-Source, Local)** and **OpenAI API (`gpt-transcribe`)**, and manage your optional OpenAI API key. On first launch, download the optional Parakeet model or choose gpt-transcribe with an API key. To download the offline model later, choose the Parakeet card and confirm; the card shows download progress in MB.<br><br>• **Dictation**: Choose your global dictation shortcut between **`Ctrl + Win` (Default)**, **`Ctrl + Space`**, **`Ctrl + Alt`**, or record an **Own shortcut** (click the box and press two keys; one of them must be Ctrl, Alt or Win), and use the mode toggle switch to switch between **Hold Shortcut to Dictate** (hold to speak, release to finish) and **Press Once to Start / Second Time to Stop**.<br><br>• **Floating Bubble & Manage Elements**: Select bubble appearance (**Active**, **Grayed Out**, or **Hidden** with shortcut-only dictation) and customize your bubble icons (drag to reorder, click − to remove, add back). |

---

## Speech-to-Text (STT) Flow

<p align="center">
  <img src="docs/flow.png" alt="OpenFlow Speech-to-Text (STT) pipeline from audio capture to Parakeet v3 or OpenAI gpt-transcribe and automatic paste or note creation." width="100%">
</p>

1. **Hold & Speak (`Ctrl` + `Win` or `microphone`)**: OpenFlow captures 16-bit PCM audio at 24 kHz and monitors RMS energy + speech-band zero-crossing rates. Pure silence is discarded automatically.
2. **Transcribe (`Parakeet v3` Local or `OpenAI API`)**: Valid speech audio is sliced into 16 kHz mono WAV segments and sent either to the bundled **Parakeet v3** model (running warm in the background on your PC) or over HTTPS to `api.openai.com/v1/audio/transcriptions` (`gpt-transcribe`).
3. **Optional AI cleanup**: Choose **Compact dictation** to compress wording without losing meaningful information or **Polish dictation** to improve grammar and phrasing. **Original** skips this step.
4. **Direct Paste (`Ctrl` + `V`)**: When an editable input field was focused before recording started, OpenFlow writes the transcript to the clipboard and dispatches `Ctrl` + `V` into the target window.
5. **Auto-Open Note (Fallback)**: When no text input field is focused—or if pasting is unavailable—OpenFlow automatically saves the dictated text as a new note and **immediately opens that note** in the UI.

---

## Pricing — How Much Can You Transcribe for $0.50?

<p align="center">
  <img src="docs/pricing.png" alt="OpenFlow STT Pricing Banner — $0.50 USD transcribes ~111 minutes (nearly 2 hours) with OpenAI gpt-transcribe, or $0.00 forever with bundled local Parakeet v3." width="100%">
</p>

OpenFlow has **zero subscriptions or middleman fees**:

| STT Engine | Cost per Minute | What **$0.50 USD** Gets You | Highlights |
| :--- | :--- | :--- | :--- |
| **Parakeet v3 (Bundled Local)** | **$0.00 / min** | **Unlimited (`∞` hours)** | Pre-installed with OpenFlow. Runs 100% offline in the background on your PC. |
| **OpenAI API (`gpt-transcribe`)** | **$0.0045 / min** | **~111 minutes (`1 hr 51 min`)** | Over **16,600 spoken words** for just `$0.50` using your own OpenAI API key. |

---

## Tech Stack & Architecture

OpenFlow is a **Windows-only desktop app** built on **Electron 37** (Chromium + **Node.js 22+**). There is no web framework and no bundler: the UI is plain HTML/CSS/JavaScript and the app logic is plain CommonJS modules, which keeps the installed app small and the code easy to read.

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Languages** | JavaScript (Node.js, CommonJS), HTML/CSS, **PowerShell 5.1** with inline C# (`Add-Type`) | App logic and UI in JS; Windows-specific helpers in PowerShell/C#. |
| **Desktop shell** | **Electron 37** | Main process (`electron/main.cjs`): windows, tray, global shortcuts, IPC. |
| **UI (renderer)** | Vanilla JS, HTML, CSS (`renderer/`) | App window, floating bubble, note editor, overlay; Light and Dark themes. Runs with `contextIsolation` and `sandbox` enabled and reaches the main process only through `electron/preload.cjs`. |
| **Audio capture** | Web Audio `AudioWorklet` (`renderer/capture-worklet.js`) | Records the selected input device as 24 kHz 16-bit PCM, detects silence vs. speech, and drives the level meter. |
| **Local speech-to-text** | **NVIDIA Parakeet TDT 0.6B v3** (int8 ONNX) via **`sherpa-onnx-node`** | Offline recognition in a separate worker process (`src/parakeet-worker.js`), so the UI never blocks. The model is downloaded on request from Hugging Face (pinned revision, SHA-256 verified, resumable). |
| **Optional GPU mode** | sherpa-onnx CUDA builds (CUDA 11.8 or 12.8, chosen by GPU generation) | NVIDIA GPU acceleration, downloaded and verified on demand (`src/gpu.js`). A built-in benchmark measures the CPU and GPU speed of the installed models. |
| **Cloud speech-to-text & AI** | **OpenAI API** over HTTPS (`gpt-transcribe`; text model selectable in Settings) | Optional. Transcription, Polish/Compact dictation and note improvement (`src/providers.js`, `src/text-completion.js`). |
| **Windows integration** | PowerShell helpers in `electron/` (`chord.ps1`, `paste.ps1`, `unmute.ps1`, `micrepair.ps1`) | Low-level keyboard hook for the shortcut chord, UI Automation to detect a focused text field and paste into it, microphone unmute/repair. |
| **Screenshots** | Bundled **Flameshot 14.0.0** (`vendor/flameshot`) | The screenshot action in the bubble. |
| **Storage & secrets** | Local JSON store in the user profile (`src/store.js`); API key encrypted with Electron **`safeStorage`** (Windows DPAPI) | Notes, history, usage and settings stay on the PC. Only audio/text you deliberately send to OpenAI leaves it. |
| **Packaging** | **electron-builder 26** (NSIS) | Small web-stub installer that downloads the app package from GitHub Releases, plus a full local installer. |
| **Tests & CI** | Node's built-in test runner (`node --test`), Electron-based `verify:*` scripts, **GitHub Actions** | Unit tests in `test/`; scripted UI/GPU/benchmark checks in `scripts/`; a Windows release build on every `v*` tag. |

### Project layout

```text
electron/   Main process, preload script, Windows PowerShell helpers
renderer/   UI: app window, bubble, notes, overlay, styles, sounds
src/        Core logic: dictation flow, providers, Parakeet (host + worker), GPU, benchmark, store, commands, shortcuts
test/       node:test unit tests and fixtures
scripts/    Package verification, UI checks, release preparation
build/      Icons, NSIS installer scripts, local-build config
docs/       Screenshots, verification notes, dictation prompts
vendor/     Bundled Flameshot build
.github/    GitHub Actions release workflow
```

### Workflows

- **Develop:** `npm ci`, then `npm start` runs the app straight from the source tree. No build step is needed.
- **Test:** `npm test` runs the unit-test suite. The `verify:*` scripts (for example `verify:settings`, `verify:gpu`, `verify:benchmark`, `verify:package`) launch Electron or inspect the packaged app to check what unit tests cannot.
- **Package:** `npm run dist` builds the NSIS web installer; `npm run dist:local` builds a full offline installer without publishing (see below).
- **Release:** pushing a `v*` tag triggers the **Build Windows release** workflow (`.github/workflows/release-build.yml`) on a `windows-latest` runner. It runs `npm ci`, the tests and `verify:*` checks, builds both installers, verifies the package, and uploads the release artifacts. Stub-installer downloads come from GitHub Releases.
- **Design principles:** local-first (offline works out of the box), no accounts or subscriptions, secrets encrypted at rest, renderer sandboxed from Node.

---

## Installation & Building from Source

### Download Installer (Recommended)

Download the latest Windows installer from the [**Releases**](https://github.com/LuiInventions/OpenFlow/releases) page:

- **`OpenFlow-Setup-1.5.41.exe`** — Lightweight Windows NSIS Web/Stub Installer (~1 MB download) with customizable install directory, Start Menu entry, and Desktop shortcut. Automatically fetches the application package from GitHub Releases during setup, opens OpenFlow, and opens the **AI features** setup, where you download the optional **Parakeet v3** model or choose gpt-transcribe with your API key. Existing models are reused; later model downloads show their progress in the Parakeet card. Notes use a narrow left rail to collapse, search, open another note, improve, and format. The rail icons line up with the first line of the note. Search in Notes shows every saved note, and long titles wrap instead of being cut off. Note improvement slides up under Copy and Save, and suggestions show a spinner while they generate. Includes Compact/Polish Dictation, verified-key onboarding, and combined Note & Dictation API usage.

Requirements: Windows 10 or Windows 11 (64-bit). An OpenAI API key is optional.

### Build from Source

Requires **Node.js 22+**:

```bash
npm ci
npm test
npm run dist
```

This builds the Windows NSIS Web Stub installer (`release/nsis-web/OpenFlow-Setup-1.5.41.exe`).

For a full installer containing the application package, built locally without publishing:

```bash
npm run dist:local
```

Output: `release-local/OpenFlow-Setup-1.5.41-local.exe`. Speech-model downloads are separate; existing models on this PC are reused.

---

## Flameshot Integration & License

OpenFlow bundles the official Windows build of [Flameshot 14.0.0](https://github.com/flameshot-org/flameshot/releases/tag/v14.0.0) for its screenshot action. Flameshot is licensed under the **GNU General Public License v3.0 (GPL-3.0-only)**, and OpenFlow is distributed under the same **GPL-3.0-only** license. See [LICENSE](LICENSE) for the full license text.
