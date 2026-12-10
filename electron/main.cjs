"use strict";

const { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net: electronNet, safeStorage, screen, session, shell, Tray } = require("electron");
const { spawn, execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { createStore } = require("../src/store");
const providers = require("../src/providers");
const flow = require("../src/flow");
const audio = require("../src/audio");
const { normalizeId: normalizeInputId } = require("../src/audio-input");
const parakeet = require("../src/parakeet");
const gpu = require("../src/gpu");
const { createSpeechBenchmark } = require("../src/speech-benchmark");
const commands = require("../src/commands");
const { createNoteSparkle } = require("../src/note-sparkle");
const { createFlameshot } = require("../src/flameshot");
const { createApiKeyStatus } = require("../src/api-key-status");
const { createTextCompletion } = require("../src/text-completion");
const { createDictationCleanup, active: cleanupActive, legacyDictationUsage } = require("../src/dictation-cleanup");
const { commitDictation } = require("../src/dictation");
const { normalizeOpenAIModel, TEXT_MODELS } = require("../src/note-improve");
const { normalizeCustom, resolveShortcut, chordSpec, recordedKey } = require("../src/shortcut");

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// Use Chromium's system proxy and certificate handling for every OpenAI call.
// Node fetch can reject a system-trusted certificate with SELF_SIGNED_CERT_IN_CHAIN.
const apiFetch = (...args) => electronNet.fetch(...args);

let mainWindow = null;
let overlayWindow = null;
let noteWindow = null;
let noteSessions = [];
let voiceNoteWindow = null;
let noteHistoryWindow = null;
let noteHistoryNoteId = "";
let tray = null;
let chord = null;
let store = null;
let noteSparkle = null;
let textCompletion = null;
let apiKeyStatus = null;
let cachedApiKey;
let dictationCleanup = null;
let quitting = false;
let overlayTimer = null;
let dictating = false;
let dictateSource = "";
let voiceNoteTarget = "note";
let pointerTimer = null;
let pointerNear = false;
let barMenuOpen = false;
let chordStarts = 0;
let shortcutRecording = false;
let targetHwnd = 0;
let notePadId = "";
let hidingBar = false;
let screenshotTool = null;
let screenshotBarBounds = null;
let pendingRefresh = null;
const deskSession = { firstLaunch: false, shownAt: 0 };
let speechChain = Promise.resolve();
let deviceOperation = false;
let gpuSetupActive = false;
let speedBenchmark = null;
const speechSessions = new Map();
const pendingCaptures = new Set();
let captureId = 0;
const root = path.join(__dirname, "..");
const startupName = "OpenFlow";
const startupPath = `"${process.execPath}"`;
const autostartAvailable = process.platform === "win32" && app.isPackaged;

function speechModelStatus(userData = app.getPath("userData")) {
  const status = parakeet.getStatus(userData);
  return speedBenchmark ? { ...status, speeds: speedBenchmark.status() } : status;
}
function gpuSetupStatus(userData) {
  const status = gpu.status(userData);
  return { ...status, installing: gpuSetupActive || status.installing };
}
function speechInUse() {
  return dictating || pendingCaptures.size > 0 || speechSessions.size > 0;
}
function localSttSelected() {
  return store?.getSettings().sttEngine !== "openai";
}
function prioritizeDictation() {
  if (!localSttSelected()) return;
  const paused = parakeet.pauseBenchmark();
  if (!paused) return;
  // Load the selected engine as soon as measuring releases it, while recording
  // is still in progress.
  paused.then(() => {
    if (!quitting && speechInUse() && localSttSelected()) {
      return parakeet.startBackground(app.getPath("userData"));
    }
  }).catch(() => {});
}
function resumeSpeedCheck() {
  if (quitting || speechInUse() || deviceOperation) return;
  if (!localSttSelected()) return syncSttEngine();
  parakeet.resumeBenchmark();
  speedBenchmark?.schedule(0);
}
async function releaseSpeechSession(token) {
  const session = speechSessions.get(token);
  if (!session || session.finishing) return;
  session.finishing = true;
  await session.pending;
  speechSessions.delete(token);
}
function resetCapture() {
  dictating = false;
  dictateSource = "";
  pendingCaptures.clear();
  Promise.all([...speechSessions.keys()].map(releaseSpeechSession)).finally(resumeSpeedCheck);
}
function setupSpeedChecks() {
  if (process.env.OPENFLOW_SMOKE === "1") return;
  const userData = app.getPath("userData");
  const busy = () => quitting || speechInUse() || deviceOperation || parakeet.getStatus(userData).downloading || parakeet.getStatus(userData).switching || parakeet.getStatus(userData).state === "loading";
  let installation;
  if (app.isPackaged) {
    try {
      const marker = path.join(path.dirname(process.execPath), "openflow-installation");
      installation = fs.statSync(marker, { bigint: true }).mtimeNs.toString();
    } catch { /* Unpacked or older builds use the app version alone. */ }
  }
  speedBenchmark = createSpeechBenchmark({
    userData, version: require("../package.json").version, installation,
    enabled: localSttSelected,
    identity: target => parakeet.speedIdentity(target, userData),
    available: () => { const card = gpu.status(userData); return { cpu: parakeet.isModelInstalled(userData), gpu: card.available && card.installed }; },
    isBusy: busy, cancel: () => parakeet.cancelBenchmark(),
    run: target => parakeet.measureSpeed(target, userData, progress => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("benchmark-progress", progress);
    }),
    onChange: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("model-install-progress", speechModelStatus(userData)); },
    onIdle: () => { if (!busy()) syncSttEngine(); },
  });
  speedBenchmark.schedule();
}

function decodeChunk(chunk) {
  let buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) buffer = buffer.subarray(2);
  if (buffer.length >= 4 && buffer[1] === 0 && buffer[3] === 0) return buffer.toString("utf16le");
  return buffer.toString("utf8");
}

function takeLines(buffer, chunk) {
  const next = buffer + decodeChunk(chunk);
  const lines = next.split(/\r?\n/);
  return { buffer: lines.pop() || "", lines };
}

function sendBar(message) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const deliver = () => {
    if (!overlayWindow.isDestroyed()) overlayWindow.webContents.send("bar-command", message);
  };
  if (overlayWindow.webContents.isLoading()) overlayWindow.webContents.once("did-finish-load", deliver);
  else deliver();
}

function toggleDictate() {
  if (dictating) endDictate();
  else beginDictate();
}

function scriptCopy(name) {
  const userData = app.getPath("userData");
  const target = path.join(userData, name);
  // Read ASAR contents directly. copyFileSync extracts to an Electron-owned
  // temporary file, which can disappear before the native copy opens it.
  const contents = fs.readFileSync(path.join(__dirname, name));
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(target, contents);
  return target;
}

function unmuteMic() {
  if (process.platform !== "win32") return;
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptCopy("unmute.ps1")], {
    windowsHide: true,
    stdio: "ignore",
    cwd: app.getPath("userData"),
  });
}

function runPowershell(args) {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      cwd: app.getPath("userData"),
    });
    child.on("error", () => resolve(1));
    child.stdout.on("data", () => {});
    child.stderr.on("data", () => {});
    child.on("exit", (code) => resolve(code == null ? 1 : code));
  });
}

let microphoneRepair = null;

function ensureMicrophone() {
  if (process.platform !== "win32" || process.env.OPENFLOW_SMOKE === "1") {
    return Promise.resolve({ ok: true, changed: false });
  }
  if (!microphoneRepair) {
    microphoneRepair = repairMicrophone().finally(() => {
      microphoneRepair = null;
    });
  }
  return microphoneRepair;
}

async function repairMicrophone() {
  try {
    const script = scriptCopy("micrepair.ps1");
    const detected = await runPowershell(["-File", script]);
    if (detected === 0) return { ok: true, changed: false };
    if (detected !== 10) return { ok: false, changed: false };
    const launcher = path.join(app.getPath("userData"), "micrepair-run.ps1");
    const quoted = script.replace(/'/g, "''");
    fs.writeFileSync(launcher, [
      "$script = '" + quoted + "'",
      "$arg = \"-NoProfile -ExecutionPolicy Bypass -File `\"$script`\" -Apply\"",
      "$proc = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $arg",
      "if ($null -eq $proc) { exit 1 }",
      "exit $proc.ExitCode",
      "",
    ].join("\r\n"));
    const applied = await runPowershell(["-File", launcher]);
    return { ok: applied === 0, changed: applied === 0 };
  } catch (_error) {
    return { ok: false, changed: false };
  }
}

function rememberTarget(hwnd) {
  const value = Number(hwnd);
  if (Number.isFinite(value) && value > 0) targetHwnd = value;
}

function beginDictate(hwnd, source) {
  if (deviceOperation && store?.getSettings().sttEngine !== "openai") return false;
  const mode = store && store.getSettings().dictationMode === "toggle" ? "toggle" : "hold";
  const next = source === "symbol" || source === "voicenote" ? source : (mode === "toggle" ? "toggle" : "chord");
  if (dictating) {
    if ((dictateSource === "symbol" || dictateSource === "toggle" || dictateSource === "voicenote") && next !== "symbol" && next !== "voicenote") {
      endDictate();
    }
    return;
  }
  if (store && store.getSettings().sttEngine !== "openai" && !parakeet.getStatus(app.getPath("userData")).installed) {
    showMain({ parakeetDownload: true });
    return false;
  }
  rememberTarget(hwnd);
  dictating = true;
  pendingCaptures.add(++captureId);
  prioritizeDictation();
  dictateSource = next;
  unmuteMic();
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    if (!overlayWindow.isVisible()) overlayWindow.showInactive();
    overlayWindow.setOpacity(1);
    overlayWindow.setIgnoreMouseEvents(false);
  }
  sendBar({ type: "start", source: next, captureId });
}

function endDictate() {
  if (!dictating) return;
  const source = dictateSource;
  dictating = false;
  dictateSource = "";
  if (source === "symbol" || source === "voicenote") pointerNear = false;
  if (source === "voicenote") sendNoteVoice({ type: "stopped" });
  sendBar({ type: "stop", source });
}

function sendNoteVoice(message) {
  // Voice notes stream either into the floating note pad or into the note editor of the main app.
  const target = voiceNoteTarget === "desk" ? mainWindow : (voiceNoteWindow || primaryNoteWindow());
  if (!target || target.isDestroyed()) return;
  const deliver = () => {
    if (target && !target.isDestroyed()) target.webContents.send("note-voice", message);
  };
  if (target.webContents.isLoading()) target.webContents.once("did-finish-load", deliver);
  else deliver();
}

// Voice note: open a fresh note pad and stream the dictation into it instead of pasting.
// With target "desk" the dictation streams into the note editor of the main app window instead.
function startVoiceNote(target) {
  if (dictating) return false;
  if (target === "desk") {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    voiceNoteTarget = "desk";
  } else {
    voiceNoteTarget = "note";
    let win = primaryNoteWindow();
    if (!win || win.isDestroyed() || !win.isVisible()) win = showNotePad("");
    else win.focus();
    voiceNoteWindow = win;
  }
  sendNoteVoice({ type: "start" });
  beginDictate(0, "voicenote");
  return true;
}

function needsKeyPrompt() {
  if (process.env.OPENFLOW_SMOKE === "1" || !store) return false;
  const settings = store.getSettings();
  return settings.sttEngine === "openai" && !readKey();
}

function isFirstDeskLaunch() {
  const settings = store.getSettings();
  return !settings.deskOpened && !settings.onboardingDone && !store.listPads().length
    && !store.listHistory().length && !readKey() && !parakeet.isModelInstalled(app.getPath("userData"));
}

function syncSttEngine(allowPausedBenchmark = false) {
  if (!store) return;
  if (!localSttSelected()) {
    // Let existing local recordings finish before releasing their worker.
    return Promise.all([speedBenchmark?.interrupt(), !speechInUse() && parakeet.stopBackground()]);
  }
  if (process.env.OPENFLOW_SMOKE === "1") return;
  const userData = app.getPath("userData");
  const model = parakeet.getStatus(userData);
  if (deviceOperation || (!allowPausedBenchmark && model.benchmarking)) return;
  if (model.installed) {
    return parakeet.startBackground(userData).then(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("model-install-progress", speechModelStatus());
    }).catch(async () => {
      // An interrupted startup load must not undo a device switch.
      const current = parakeet.getStatus(userData);
      if (localSttSelected() && !deviceOperation && model.device === "gpu" && current.device === "gpu" && current.state === "error") {
        await parakeet.stopBackground();
        parakeet.configureDevice("cpu");
        store.updateSettings({ parakeetDevice: "cpu" });
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desk-refresh", {});
        dialog.showMessageBox({ type: "info", title: "OpenFlow", message: "GPU dictation could not start", detail: "OpenFlow switched back to CPU. You can retry GPU setup in Settings.", buttons: ["OK"] }).catch(() => {});
      }
    });
  }
}

function warmSttAtStartup() {
  if (deviceOperation || !localSttSelected()) return;
  const model = parakeet.getStatus(app.getPath("userData"));
  if (!model.benchmarking) return syncSttEngine();
  if (!model.installed || model.state === "ready") return;
  if (model.benchmarking === "gpu" && model.device === "gpu") return;
  // Preserve the ordinary startup warm-up even if a separate benchmark is
  // running. Pause its native work for the duration of model initialization.
  parakeet.pauseBenchmark()?.then(() => syncSttEngine(true)).catch(() => {}).finally(resumeSpeedCheck);
}

function showMain(refresh) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.moveTop();
  mainWindow.focus();
  const payload = { ...(refresh || {}) };
  if (needsKeyPrompt()) payload.askKey = true;
  pendingRefresh = payload;
  const send = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("desk-refresh", pendingRefresh || {});
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once("did-finish-load", send);
  else send();
}

function placeBar(width, height) {
  if (hidingBar) return;
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const area = screen.getPrimaryDisplay().workArea;
  const safeWidth = Math.max(56, Math.min(640, Math.round(Number(width) || 72)));
  const safeHeight = Math.max(18, Math.min(460, Math.round(Number(height) || 18)));
  const next = {
    x: Math.round(area.x + (area.width - safeWidth) / 2),
    y: Math.round(area.y + area.height - safeHeight - 12),
    width: safeWidth,
    height: safeHeight,
  };
  const current = overlayWindow.getBounds();
  if (current.x === next.x && current.y === next.y && current.width === next.width && current.height === next.height) return;
  overlayWindow.setBounds(next);
}

const NOTE_WIDTH = 620;
const NOTE_HEIGHT = 450;

function liveNoteSessions() {
  noteSessions = noteSessions.filter((session) => session.win && !session.win.isDestroyed());
  return noteSessions;
}

function rememberNoteWindow(win) {
  if (win && !win.isDestroyed()) noteWindow = win;
  else {
    const sessions = liveNoteSessions();
    noteWindow = sessions.length ? sessions[sessions.length - 1].win : null;
  }
}

function sessionForWindow(win) {
  if (!win) return null;
  return liveNoteSessions().find((session) => session.win === win) || null;
}

function sessionByPad(id) {
  if (!id) return null;
  return liveNoteSessions().find((session) => session.padId === id) || null;
}

function primaryNoteWindow() {
  const sessions = liveNoteSessions();
  const focused = sessions.find((session) => session.win.isFocused());
  if (focused) return focused.win;
  const visible = [...sessions].reverse().find((session) => session.win.isVisible());
  if (visible) return visible.win;
  return sessions.length ? sessions[sessions.length - 1].win : null;
}

function getNoteBounds() {
  try {
    const display = screen.getPrimaryDisplay();
    const area = display ? display.workArea : { x: 0, y: 0, width: 1920, height: 1080 };
    return {
      x: Math.round(area.x + (area.width - NOTE_WIDTH) / 2),
      y: Math.round(area.y + area.height - NOTE_HEIGHT - 88),
      width: NOTE_WIDTH,
      height: NOTE_HEIGHT,
    };
  } catch (_e) {
    return { x: 100, y: 100, width: NOTE_WIDTH, height: NOTE_HEIGHT };
  }
}

function boundsBeside(anchor) {
  if (!anchor || anchor.isDestroyed()) return getNoteBounds();
  const current = anchor.getBounds();
  const display = screen.getDisplayNearestPoint({ x: current.x, y: current.y });
  const area = display.workArea;
  const gap = 16;
  let x = current.x + current.width + gap;
  let y = current.y;
  if (x + NOTE_WIDTH > area.x + area.width) x = current.x - NOTE_WIDTH - gap;
  if (x < area.x) x = area.x;
  if (y + NOTE_HEIGHT > area.y + area.height) y = area.y + area.height - NOTE_HEIGHT;
  if (y < area.y) y = area.y;
  return { x: Math.round(x), y: Math.round(y), width: NOTE_WIDTH, height: NOTE_HEIGHT };
}

function padPayload(id) {
  let padData = { id: "", title: "Note", content: "" };
  if (id && store) {
    const found = store.listPads().find((row) => row.id === id);
    if (found) padData = { id: found.id, title: found.title || "Note", content: found.content || "" };
  }
  return padData;
}

function deliverNote(session, padData) {
  if (!session || !session.win || session.win.isDestroyed()) return;
  const deliver = () => {
    if (!session.win || session.win.isDestroyed()) return;
    session.win.webContents.send("note-show", padData);
  };
  if (session.win.webContents.isLoading()) session.win.webContents.once("did-finish-load", deliver);
  else deliver();
}

function revealNote(win) {
  if (!win || win.isDestroyed()) return;
  const show = () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.setAlwaysOnTop(true, "pop-up-menu");
    win.moveTop();
    win.focus();
  };
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", show);
  else show();
}

function senderWindow(event) {
  if (!event || !event.sender) return null;
  try {
    return BrowserWindow.fromWebContents(event.sender);
  } catch (_error) {
    return null;
  }
}

function createNoteSession(bounds, padId) {
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    title: "Note",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const session = { win, padId: padId || "" };
  noteSessions.push(session);
  rememberNoteWindow(win);
  win.webContents.setBackgroundThrottling(false);
  win.on("focus", () => rememberNoteWindow(win));
  win.on("closed", () => {
    noteSessions = noteSessions.filter((item) => item.win !== win);
    if (voiceNoteWindow === win) voiceNoteWindow = null;
    if (noteWindow === win) rememberNoteWindow(null);
  });
  win.loadFile(path.join(root, "renderer", "note.html"));
  return session;
}

function showNotePad(id) {
  const wanted = id || "";
  if (wanted) {
    const existing = sessionByPad(wanted);
    if (existing) {
      existing.padId = wanted;
      notePadId = wanted;
      rememberNoteWindow(existing.win);
      deliverNote(existing, padPayload(wanted));
      revealNote(existing.win);
      return existing.win;
    }
  } else {
    const visible = primaryNoteWindow();
    if (visible && visible.isVisible()) {
      rememberNoteWindow(visible);
      revealNote(visible);
      return visible;
    }
  }
  const anchor = wanted ? primaryNoteWindow() : null;
  const bounds = anchor ? boundsBeside(anchor) : getNoteBounds();
  const session = createNoteSession(bounds, wanted);
  notePadId = wanted;
  deliverNote(session, padPayload(wanted));
  revealNote(session.win);
  return session.win;
}

function openFreshNote(anchor) {
  const base = anchor && !anchor.isDestroyed() ? anchor : primaryNoteWindow();
  const bounds = base ? boundsBeside(base) : getNoteBounds();
  const session = createNoteSession(bounds, "");
  notePadId = "";
  deliverNote(session, padPayload(""));
  revealNote(session.win);
  return { id: "", isDraft: true, title: "Note", content: "" };
}

function historyRows(id) {
  return ensureNoteSparkle().versions(id)
    .filter((row) => row.kind === "improve")
    .map((row) => ({
      id: row.id,
      label: row.label,
      created_at: row.created_at,
      content: row.content,
      diff: row.diff,
    }));
}

function placeNoteHistory(anchor) {
  const pad = 14;
  const gap = 12;
  const point = { x: Math.round(Number(anchor.x) || 0), y: Math.round(Number(anchor.y) || 0) };
  const display = screen.getDisplayNearestPoint(point);
  const area = display.workArea;
  const cardWidth = Math.max(300, Math.min(380, Math.round((Number(anchor.width) || 480) * 0.72)));
  const cardHeight = Math.max(320, Math.round(Number(anchor.height) || 520));
  let width = cardWidth + pad * 2;
  let height = cardHeight + pad * 2;
  let x = Math.round(point.x + (Number(anchor.width) || 0) + gap - pad);
  let y = Math.round(point.y - pad);
  if (height > area.height) {
    height = area.height;
    y = area.y;
  }
  if (y < area.y) y = area.y;
  if (y + height > area.y + area.height) y = area.y + area.height - height;
  if (x + width > area.x + area.width - 8) x = area.x + area.width - width - 8;
  if (x < area.x + 8) x = area.x + 8;
  return { x, y, width, height };
}

function deliverHistory(id) {
  if (!noteHistoryWindow || noteHistoryWindow.isDestroyed()) return;
  const contents = noteHistoryWindow.webContents;
  const payload = { id, rows: historyRows(id) };
  const send = () => {
    if (!noteHistoryWindow || noteHistoryWindow.isDestroyed() || contents.isDestroyed()) return;
    contents.send("note-history", payload);
  };
  send();
  if (contents.isLoading()) contents.once("did-stop-loading", send);
}

function closeNoteHistory() {
  noteHistoryNoteId = "";
  if (noteHistoryWindow && !noteHistoryWindow.isDestroyed()) noteHistoryWindow.close();
  noteHistoryWindow = null;
  return { open: false };
}

function historyAnchor(payload, event) {
  const sender = senderWindow(event);
  const given = (payload && payload.anchor) || {};
  const gx = Number(given.x);
  const gy = Number(given.y);
  if (sender && !sender.isDestroyed()) {
    const bounds = sender.getBounds();
    const inside = Number.isFinite(gx) && Number.isFinite(gy)
      && gx >= bounds.x - 24 && gx <= bounds.x + bounds.width + 24
      && gy >= bounds.y - 24 && gy <= bounds.y + bounds.height + 24;
    if (inside) {
      return {
        x: gx,
        y: gy,
        width: Math.round(Number(given.width) || bounds.width),
        height: Math.round(Number(given.height) || bounds.height),
      };
    }
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }
  return {
    x: Number.isFinite(gx) ? gx : 0,
    y: Number.isFinite(gy) ? gy : 0,
    width: Math.round(Number(given.width) || 480),
    height: Math.round(Number(given.height) || 520),
  };
}

function raiseHistory(win) {
  if (!win || win.isDestroyed()) return;
  try { win.setAlwaysOnTop(true, "pop-up-menu"); } catch (_error) {}
  win.show();
  win.moveTop();
  win.focus();
}

async function openNoteHistory(payload, event) {
  const id = String((payload && payload.id) || "");
  if (!id) return { open: false };
  if (noteHistoryWindow && !noteHistoryWindow.isDestroyed() && noteHistoryNoteId === id && noteHistoryWindow.isVisible() && noteHistoryWindow.isFocused()) {
    return closeNoteHistory();
  }
  const bounds = placeNoteHistory(historyAnchor(payload, event));
  if (!noteHistoryWindow || noteHistoryWindow.isDestroyed()) {
    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      thickFrame: false,
      title: "History",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    noteHistoryWindow = win;
    win.on("closed", () => {
      if (noteHistoryWindow === win) noteHistoryWindow = null;
      noteHistoryNoteId = "";
    });
    const loaded = new Promise((resolve) => {
      win.webContents.once("did-finish-load", resolve);
    });
    win.loadFile(path.join(root, "renderer", "note-history.html"), { query: { id } });
    await loaded;
    if (!noteHistoryWindow || noteHistoryWindow.isDestroyed() || noteHistoryWindow !== win) return { open: false };
  } else {
    noteHistoryWindow.setBounds(bounds);
  }
  noteHistoryNoteId = id;
  deliverHistory(id);
  raiseHistory(noteHistoryWindow);
  return { open: true };
}

function beginModelDownload() {
  const userData = app.getPath("userData");
  let lastSent = 0;
  let lastPhase = "";
  const deliver = progress => {
    const now = Date.now();
    if (!progress.done && !progress.error && progress.phase === lastPhase && now - lastSent < 120) return;
    lastSent = now;
    lastPhase = progress.phase;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("model-install-progress", speechModelStatus(userData));
  };
  if (!deviceOperation && !parakeet.getStatus(userData).downloading) {
    parakeet.ensureModelFiles(userData, deliver, { fetchImpl: apiFetch }).then(() => {
      if (localSttSelected()) {
        syncSttEngine();
        speedBenchmark?.schedule(0);
      }
      applyFloatingBubbleState();
      refreshDesk();
    }).catch(() => { refreshDesk(); });
  }
  return { started: true, parakeet: speechModelStatus(userData) };
}

function pipeName() {
  return `OpenFlowPaste-${process.pid}`;
}

function syncChordShortcut(shortcut) {
  if (process.platform !== "win32" || process.env.OPENFLOW_SMOKE === "1") return;
  const socket = net.connect(`\\\\.\\pipe\\${pipeName()}`);
  const timer = setTimeout(() => socket.destroy(), 1500);
  socket.on("connect", () => {
    socket.write(`chord ${shortcut || "ctrl+win"}\n`);
  });
  socket.on("data", () => {
    clearTimeout(timer);
    socket.destroy();
  });
  socket.on("error", () => {
    clearTimeout(timer);
    socket.destroy();
  });
}

function startChord() {
  if (process.platform !== "win32" || process.env.OPENFLOW_SMOKE === "1" || chordStarts >= 3) return;
  chordStarts += 1;
  const initialChord = store ? chordSpec(store.getSettings()) : "ctrl+win";
  chord = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptCopy("chord.ps1")], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    cwd: app.getPath("userData"),
    env: Object.assign({}, process.env, {
      OPENFLOW_PIPE: pipeName(),
      OPENFLOW_CHORD: initialChord,
      OPENFLOW_PARENT_PID: String(process.pid),
      OPENFLOW_LOG: path.join(app.getPath("userData"), "paste.log"),
    }),
  });
  let buffer = "";
  chord.stderr.on("data", () => {});
  chord.stdout.on("data", (chunk) => {
    const parsed = takeLines(buffer, chunk);
    buffer = parsed.buffer;
    for (const line of parsed.lines) {
      const text = line.trim();
      if (text.startsWith("focus ")) {
        if (!dictating) rememberTarget(text.slice(6));
      } else if (text.startsWith("dictate-down")) {
        beginDictate(text.slice("dictate-down".length), "chord");
      } else if (text === "dictate-up") {
        if (dictateSource === "chord") endDictate();
      } else if (text.startsWith("rec-key ")) {
        const [vk, charCode] = text.slice(8).split(" ").map(Number);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("shortcut-key", recordedKey(vk, charCode));
      }
    }
  });
  chord.on("exit", (code) => {
    chord = null;
    if (!quitting && code) setTimeout(startChord, 600);
  });
}

function watchPointer() {
  if (pointerTimer) clearInterval(pointerTimer);
  pointerTimer = setInterval(() => {
    if (!overlayWindow || overlayWindow.isDestroyed() || dictating) return;
    const settings = store ? store.getSettings() : {};
    if (settings.floatingBubble === "hidden") {
      if (pointerNear) {
        pointerNear = false;
        sendBar({ type: "far" });
      }
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getPrimaryDisplay().workArea;
    const center = area.x + area.width / 2;
    const bottom = area.y + area.height;
    const reachX = pointerNear ? (barMenuOpen ? overlayWindow.getBounds().width / 2 : 140) : 44;
    const reachY = pointerNear ? (barMenuOpen ? 330 : 58) : 36;
    const hit = Math.abs(cursor.x - center) <= reachX && bottom - cursor.y <= reachY && bottom - cursor.y >= -18;
    if (hit === pointerNear) return;
    pointerNear = hit;
    if (!hit) barMenuOpen = false;
    sendBar({ type: hit ? "near" : "far" });
  }, 50);
}

function stopChord() {
  if (chord && !chord.killed) chord.kill();
  chord = null;
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(root, "renderer", "tray.png")).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip("OpenFlow");
  const menu = Menu.buildFromTemplate([
    { label: "Listen", click: () => toggleDictate() },
    { label: "New Note", click: () => openFreshNote() },
    { label: "Open Window", click: () => showMain() },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]);
  tray.on("click", () => showMain());
  tray.on("double-click", () => showMain());
  tray.on("right-click", () => tray.popUpContextMenu(menu));
}

function keyPath() {
  return path.join(app.getPath("userData"), "api-key.bin");
}

function readKey() {
  if (cachedApiKey !== undefined) return cachedApiKey;
  const file = keyPath();
  if (!fs.existsSync(file)) return (cachedApiKey = "");
  try {
    const payload = fs.readFileSync(file);
    if (safeStorage.isEncryptionAvailable()) return (cachedApiKey = safeStorage.decryptString(payload));
    return (cachedApiKey = payload.toString("utf8"));
  } catch (_error) {
    return "";
  }
}

function writeKey(value) {
  const file = keyPath();
  const text = String(value || "");
  if (!text) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    cachedApiKey = "";
    return;
  }
  const payload = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(text)
    : Buffer.from(text, "utf8");
  fs.writeFileSync(file, payload);
  cachedApiKey = text;
}

function ensureApiKeyStatus() {
  if (!apiKeyStatus) apiKeyStatus = createApiKeyStatus({
    readKey, fetchImpl: apiFetch,
    onChange(next) {
      // Also remove rejected keys left by older versions or revoked later.
      if (next.state === "invalid") writeKey("");
      if (store) { refreshDesk(); applyFloatingBubbleState(); }
    },
  });
  return apiKeyStatus;
}

const baseBubbleElements = ["voice", "note", "tune", "shot"];
// New installs start with a calmer bubble: microphone and voice note can be added in Settings.
const defaultBubbleElements = ["note", "tune", "shot"];

function commandsDir() {
  return path.join(app.getPath("userData"), "commands");
}

// Built-in elements plus one "cmd:<id>" element per stored command.
function validBubbleIds() {
  return [...baseBubbleElements, ...(store ? store.listCommands().map((row) => `cmd:${row.id}`) : [])];
}

function ensureCommandsScripts() {
  if (!store) return;
  const dir = commandsDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const cmd of store.listCommands()) {
      const p = commands.scriptPath(dir, cmd);
      if (!fs.existsSync(p)) {
        commands.writeScript(dir, cmd);
      }
    }
  } catch {}
}

function refreshDesk() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desk-refresh", {});
}

function ensureTextCompletion() {
  if (!textCompletion) textCompletion = createTextCompletion({
    store, readKey, keyReady: () => ensureApiKeyStatus().ready(), rejectKey: (key, message) => ensureApiKeyStatus().reject(key, message), fetchImpl: apiFetch,
  });
  return textCompletion;
}

function ensureDictationCleanup() {
  if (!dictationCleanup) dictationCleanup = createDictationCleanup({ store, completion: ensureTextCompletion() });
  return dictationCleanup;
}

function ensureNoteSparkle() {
  if (!noteSparkle) {
    noteSparkle = createNoteSparkle({
      store,
      readKey,
      textCompletion: ensureTextCompletion(),
      fetchImpl: apiFetch,
    });
  }
  return noteSparkle;
}

function publicSettings() {
  const settings = store.getSettings();
  const sttEngine = settings.sttEngine === "openai" ? "openai" : "parakeet";
  const shortcut = resolveShortcut(settings);
  const customShortcut = normalizeCustom(settings.customShortcut) || resolveShortcut({ dictationShortcut: "custom" });
  const dictationMode = settings.dictationMode === "toggle" ? "toggle" : "hold";
  const validFloatingBubble = ["active", "dimmed", "hidden"];
  const floatingBubble = validFloatingBubble.includes(settings.floatingBubble) ? settings.floatingBubble : "active";
  const defaultElements = defaultBubbleElements;
  const validIds = validBubbleIds();
  const bubbleElements = Array.isArray(settings.bubbleElements)
    ? settings.bubbleElements.filter((id) => validIds.includes(id))
    : defaultElements;
  return {
    ...settings,
    autostartAvailable,
    openAtLogin: !autostartAvailable || isAutostartEnabled(),
    sttEngine,
    dictationShortcut: shortcut.id,
    shortcutKeys: shortcut.labels,
    customShortcut: { keys: customShortcut.keys, labels: customShortcut.labels },
    dictationMode,
    floatingBubble,
    bubbleElements: bubbleElements.length ? bubbleElements : defaultElements,
    voiceNoteButton: settings.voiceNoteButton !== false,
    hasKey: Boolean(readKey()),
    apiKeyStatus: ensureApiKeyStatus().status(),
    hasWorkingKey: ensureApiKeyStatus().ready(),
    noteImproveEnabled: ensureApiKeyStatus().ready() && settings.noteImproveEnabled !== false,
    dictationCleanupEnabled: ensureApiKeyStatus().ready() && settings.dictationCleanupEnabled === true,
    textModelReady: ensureTextCompletion().usable(),
    textImprovementModels: TEXT_MODELS,
    parakeet: speechModelStatus(),
    gpu: gpuSetupStatus(app.getPath("userData")),
  };
}

function isAutostartEnabled() {
  return app.getLoginItemSettings({ path: startupPath }).launchItems.some(item =>
    item.scope === "user" && item.name === startupName && item.enabled);
}

function applyFloatingBubbleState() {
  if (!store || !overlayWindow || overlayWindow.isDestroyed()) return;
  const settings = store.getSettings();
  const mode = settings.floatingBubble || "active";
  const validIds = validBubbleIds();
  const filtered = Array.isArray(settings.bubbleElements) ? settings.bubbleElements.filter((id) => validIds.includes(id)) : [];
  const elements = filtered.length ? filtered : defaultBubbleElements;
  overlayWindow.setOpacity(1);
  if (mode === "hidden" && !dictating) {
    overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  } else {
    overlayWindow.setIgnoreMouseEvents(false);
  }
  if (!overlayWindow.isVisible()) overlayWindow.showInactive();
  sendBar({
    type: "config",
    sounds: settings.sounds !== false,
    soundVolume: settings.soundVolume,
    inputDeviceId: normalizeInputId(settings.inputDeviceId),
    floatingBubble: mode,
    bubbleElements: elements,
    voiceNoteButton: settings.voiceNoteButton !== false,
    dictationCleanupEnabled: ensureApiKeyStatus().ready() && settings.dictationCleanupEnabled === true,
    dictationCleanupMode: settings.dictationCleanupMode || "raw",
    textModelReady: ensureTextCompletion().usable(),
    commands: store.listCommands().map((row) => ({ id: row.id, name: row.name, type: row.type, icon: row.icon })),
  });
}

function sendOverlay(state) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  clearTimeout(overlayTimer);
  const mode = !state || !state.mode || state.mode === "hidden" ? "idle" : state.mode;
  const settings = store?.getSettings();
  const next = { ...state, mode, sounds: settings?.sounds !== false, soundVolume: settings?.soundVolume };
  if (!overlayWindow.isVisible()) overlayWindow.showInactive();
  const deliver = () => {
    if (!overlayWindow.isDestroyed()) overlayWindow.webContents.send("overlay-state", next);
  };
  if (overlayWindow.webContents.isLoading()) overlayWindow.webContents.once("did-finish-load", deliver);
  else deliver();
  if (mode === "result" || mode === "error") {
    overlayTimer = setTimeout(() => sendOverlay({ mode: "idle" }), 1400);
  }
}

function library() {
  return {
    corrections: store.listCorrections(),
    dictionary: store.listDictionary(),
    automations: store.listAutomations(),
  };
}

async function completeChat(requestFactory) {
  const request = requestFactory({
    provider: "openai",
    apiKey: readKey(),
  });
  const body = await providers.postJson(apiFetch, request);
  return providers.parseChatText(body);
}

async function translateText(text, targetLanguage) {
  const output = await completeChat((base) => providers.translationRequest({
    ...base,
    text,
    targetLanguage: targetLanguage || store.getSettings().targetLanguage,
  }));
  store.addTranslation({ source_text: text, output_text: output, target_language: targetLanguage || store.getSettings().targetLanguage });
  return output;
}

let pasteChain = Promise.resolve();

function waitUntilListeningStops() {
  if (!dictating) return Promise.resolve();
  const started = Date.now();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!dictating || Date.now() - started > 120000) {
        clearInterval(timer);
        resolve();
      }
    }, 40);
  });
}

function pasteLog(line) {
  try {
    const file = path.join(app.getPath("userData"), "paste.log");
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch (error) {
    console.error(error);
  }
}

function pasteWithScript(text, hwnd) {
  return new Promise((resolve) => {
    pasteLog(`fallback hwnd=${hwnd || 0} chars=${String(text).length}`);
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptCopy("paste.ps1"),
    ], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      cwd: app.getPath("userData"),
      env: Object.assign({}, process.env, {
        OPENFLOW_PASTE_HWND: String(hwnd || 0),
        OPENFLOW_PASTE_B64: Buffer.from(String(text), "utf8").toString("base64"),
        OPENFLOW_LOG: path.join(app.getPath("userData"), "paste.log"),
      }),
    });
    let buffer = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve("error");
    }, 8000);
    child.stdout.on("data", (chunk) => {
      buffer += decodeChunk(chunk);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve("error");
    });
    child.on("exit", () => {
      clearTimeout(timer);
      const line = buffer.trim();
      if (line === "ok") resolve("ok");
      else if (line === "miss") resolve("miss");
      else resolve("error");
    });
  });
}

function askPipeOnce(text, hwnd) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const socket = net.connect(`\\\\.\\pipe\\${pipeName()}`);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish("error"), 8000);
    socket.on("connect", () => {
      const payload = Buffer.from(String(text), "utf8").toString("base64");
      socket.write(`paste ${hwnd || 0} ${payload}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += decodeChunk(chunk);
      const line = buffer.trim();
      if (line.startsWith("ok")) finish("ok");
      else if (line.startsWith("miss")) finish("miss");
    });
    socket.on("error", () => finish("error"));
    socket.on("end", () => {
      const line = buffer.trim();
      if (line.startsWith("ok")) finish("ok");
      else if (line.startsWith("miss")) finish("miss");
      else finish("error");
    });
  });
}

function saveTranscriptNote(text) {
  const body = String(text || "").trim();
  const created = store.savePad({ title: "Note", content: body });
  store.addNotification({ title: "Note", body: "No text field focused — saved as note" });
  showNotePad(created.id);
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.webContents.send("desk-refresh", {});
  }
  return created;
}

function pasteText(text, hwnd = targetHwnd) {
  const value = String(text || "");
  if (!value.trim()) return Promise.resolve();
  const typed = /\s$/.test(value) ? value : `${value} `;
  const run = pasteChain.then(async () => {
    await waitUntilListeningStops();
    clipboard.writeText(typed);
    if (process.platform !== "win32") return;
    let outcome = "error";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      outcome = await askPipeOnce(typed, hwnd);
      pasteLog(`pipe hwnd=${hwnd || 0} attempt=${attempt} ${outcome}`);
      if (outcome !== "error") break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (outcome === "error") outcome = await pasteWithScript(typed, hwnd);
    pasteLog(`result ${outcome}`);
    if (outcome !== "ok") saveTranscriptNote(value);
  });
  pasteChain = run.then(() => {}, () => {});
  return run;
}

function audioBytes(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value && Array.isArray(value.data)) return Buffer.from(value.data);
  if (Array.isArray(value)) return Buffer.from(value);
  throw new Error("Recording is unreadable.");
}

function enqueueSpeech(work) {
  const run = speechChain.then(work, work);
  speechChain = run.then(() => {}, () => {});
  return run;
}

function openSpeechSession(payload) {
  if (deviceOperation && store?.getSettings().sttEngine !== "openai") throw new Error("The speech model is switching devices. Please wait a moment.");
  const token = crypto.randomUUID();
  const now = Date.now();
  for (const [key, session] of speechSessions) {
    if (now - session.created > 6 * 60 * 60 * 1000) void releaseSpeechSession(key);
  }
  const sttEngine = store && store.getSettings().sttEngine === "openai" ? "openai" : "parakeet";
  speechSessions.set(token, {
    created: now,
    sttEngine,
    texts: [],
    language: "",
    pending: Promise.resolve(),
    failed: null,
    voice: Boolean(payload && payload.voice),
    targetHwnd,
  });
  prioritizeDictation();
  return { token };
}

function liveVoiceText(raw) {
  let text = String(raw || "").trim();
  try {
    text = flow.prepareTranscript(text, library()).text || text;
  } catch (_error) {}
  if (text) sendNoteVoice({ type: "text", text });
}

async function commitTranscript(raw, prepared, meta) {
  return commitDictation({ store, cleanup: ensureDictationCleanup(), translateText, pasteText }, raw, prepared, {
    ...meta,
    targetHwnd: meta.targetHwnd == null ? targetHwnd : meta.targetHwnd,
    sttEngine: meta.sttEngine || (store.getSettings().sttEngine === "openai" ? "openai" : "parakeet"),
  });
}

function registerHotkey() {
  return true;
}

function createWindows() {
  deskSession.firstLaunch = isFirstDeskLaunch();
  // Fixed size: the window cannot be resized, maximized or made full screen.
  mainWindow = new BrowserWindow({
    width: 820,
    height: 540,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: "OpenFlow",
    icon: path.join(root, "build", "icon.png"),
    backgroundColor: store.getSettings().theme === "light" ? "#faf9f7" : "#181918",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setBackgroundThrottling(false);
  mainWindow.loadFile(path.join(root, "renderer", "index.html"));
  mainWindow.on("close", (event) => {
    if (quitting || process.env.OPENFLOW_SMOKE === "1") return;
    event.preventDefault();
    closeNoteHistory();
    mainWindow.hide();
  });
  mainWindow.on("hide", () => {
    closeNoteHistory();
    if (shortcutRecording && store) {
      shortcutRecording = false;
      syncChordShortcut(chordSpec(store.getSettings()));
    }
  });
  mainWindow.on("show", () => {
    if (!deskSession.shownAt) {
      deskSession.shownAt = Date.now();
      refreshDesk();
    }
    if (process.env.OPENFLOW_SMOKE === "1") return;
    if (!store.getSettings().deskOpened) store.updateSettings({ deskOpened: true });
    if (!needsKeyPrompt()) return;
    pendingRefresh = { ...(pendingRefresh || {}), askKey: true };
    const send = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("desk-refresh", pendingRefresh || {});
    };
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once("did-finish-load", send);
    else send();
  });
  mainWindow.once("ready-to-show", () => {
    const smoke = process.env.OPENFLOW_SMOKE === "1";
    if (smoke || deskSession.firstLaunch || needsKeyPrompt() || process.argv.includes("--installed")) mainWindow.show();
  });
  if (process.env.OPENFLOW_SMOKE === "1") {
    const required = ["Dictation", "Notes", "Usage", "Settings"];
    mainWindow.webContents.on("did-fail-load", () => app.exit(1));
    mainWindow.webContents.on("did-finish-load", async () => {
      try {
        const text = await mainWindow.webContents.executeJavaScript(`new Promise((resolve) => {
          const start = Date.now();
          const timer = setInterval(() => {
            const nav = document.querySelector("#nav");
            const value = nav ? nav.textContent : "";
            if (value.includes("Dictation") && value.includes("Settings")) {
              clearInterval(timer);
              resolve(value);
            } else if (Date.now() - start > 5000) {
              clearInterval(timer);
              resolve(value);
            }
          }, 50);
        })`);
        const missing = required.filter((label) => !String(text).includes(label));
        if (missing.length) {
          console.error(`SMOKE_MISSING ${missing.join(",")}`);
          app.exit(2);
          return;
        }
        app.exit(0);
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    });
  }

  overlayWindow = new BrowserWindow({
    width: 72,
    height: 18,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    thickFrame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  overlayWindow.webContents.on("render-process-gone", resetCapture);
  overlayWindow.on("closed", resetCapture);
  overlayWindow.webContents.setBackgroundThrottling(false);
  overlayWindow.loadFile(path.join(root, "renderer", "overlay.html"));
  overlayWindow.once("ready-to-show", () => {
    placeBar(72, 18);
    applyFloatingBubbleState();
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function restoreBar() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.setOpacity(1);
  if (!overlayWindow.isVisible()) overlayWindow.showInactive();
  const isHidden = (store && store.getSettings().floatingBubble) === "hidden";
  if (isHidden && !dictating) overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  else overlayWindow.setIgnoreMouseEvents(false);
}

function writeIniPairs(file, pairs) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { text = ""; }
  const lines = text.split(/\r?\n/);
  let general = lines.findIndex((line) => line.trim().toLowerCase() === "[general]");
  if (general < 0) {
    if (lines.length && lines[lines.length - 1] !== "") lines.push("");
    lines.push("[General]");
    general = lines.length - 1;
  }
  const wanted = new Map(Object.entries(pairs).map(([key, value]) => [key.toLowerCase(), [key, value]]));
  let sectionEnd = lines.length;
  for (let index = general + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) {
      sectionEnd = index;
      break;
    }
    const match = /^\s*([A-Za-z0-9_]+)\s*=/.exec(lines[index]);
    if (!match) continue;
    const found = wanted.get(match[1].toLowerCase());
    if (!found) continue;
    lines[index] = `${found[0]}=${found[1]}`;
    wanted.delete(match[1].toLowerCase());
  }
  const insert = [];
  for (const [, pair] of wanted) insert.push(`${pair[0]}=${pair[1]}`);
  lines.splice(general + 1, 0, ...insert);
  fs.writeFileSync(file, `${lines.join("\r\n").replace(/\s+$/, "")}\r\n`);
}

function flameshotTheme() {
  return {
    uiColor: "#000000",
    contrastUiColor: "#ffffff",
    drawColor: "#000000",
    userColors: "#000000, #ffffff, #4d4d4d, #b3b3b3, #808080",
    showHelp: "false",
    showStartupLaunchMessage: "false",
    disabledTrayIcon: "true",
    checkForUpdates: "false",
    startupLaunch: "false",
    autoCloseIdleDaemon: "false",
    saveAfterCopy: "false",
    copyPathAfterSave: "false",
    useJpgForClipboard: "false",
  };
}

function writeFlameshotTheme(exe) {
  const files = [path.join(path.dirname(exe), "flameshot.ini")];
  if (process.env.APPDATA) files.push(path.join(process.env.APPDATA, "flameshot", "flameshot.ini"));
  for (const file of files) {
    try { writeIniPairs(file, flameshotTheme()); } catch { /* the other location can still apply */ }
  }
}

function flameshotExe() {
  const roots = [
    path.join(process.resourcesPath, "flameshot"),
    path.join(root, "vendor", "flameshot", "flameshot-14.0.0-win64"),
  ];
  for (const base of roots) {
    const exe = path.join(base, "bin", "flameshot.exe");
    if (fs.existsSync(exe)) return exe;
  }
  return "";
}

async function screenshotRequest(command, pid, exe) {
  if (!chord || chord.killed) return false;
  const deadline = Date.now() + 1600;
  const connectDeadline = Date.now() + 250;
  while (Date.now() < connectDeadline) {
    const result = await new Promise(resolve => {
      const socket = net.connect(`\\\\.\\pipe\\${pipeName()}-Screenshot`);
      let settled = false, sent = false, response = "";
      const finish = value => {
        if (settled) return;
        settled = true; clearTimeout(timer); socket.destroy(); resolve(value);
      };
      const timer = setTimeout(() => finish(sent ? "uncertain" : false), Math.max(1, deadline - Date.now()));
      socket.on("connect", () => {
        sent = true;
        socket.write(`${command} ${pid || 0} ${Buffer.from(exe, "utf8").toString("base64")}\n`);
      });
      socket.on("data", chunk => {
        response += decodeChunk(chunk);
        if (response.includes("\n")) finish(response.trim() === "ok");
      });
      // Only retry connections that could not deliver a request. Retrying a
      // delivered hotkey could otherwise create two captures.
      socket.on("error", error => finish(!sent && ["ENOENT", "EBUSY", "ECONNREFUSED"].includes(error.code) ? "retry" : sent ? "uncertain" : false));
      socket.on("end", () => finish(response.trim() === "ok" ? true : sent && !response.trim() ? "uncertain" : false));
    });
    if (result !== "retry") return result;
    if (Date.now() + 20 >= connectDeadline) return false;
    await delay(20);
  }
  return false;
}

async function triggerScreenshot(pid, exe) {
  const result = await screenshotRequest("open", pid, exe);
  if (result === true) return true;
  // A lost reply must not launch a second overlay when the first request did
  // open selection. Query the actual window before using the cold fallback.
  return result === "uncertain" && await screenshotRequest("state", pid, exe) === true;
}

async function waitForScreenshot(pid, exe) {
  if (await screenshotRequest("state", pid, exe) === true) return true;
  // Also verify the cold GUI path when the shortcut helper is unavailable.
  const { desktopCapturer } = require("electron");
  const deadline = Date.now() + 2000;
  do {
    const windows = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } });
    if (windows.some(window => window.name.toLowerCase() === "flameshot")) return true;
    await delay(20);
  } while (Date.now() < deadline);
  return false;
}

function getScreenshotTool() {
  if (screenshotTool) return screenshotTool;
  const exe = flameshotExe();
  if (!exe) return null;
  screenshotTool = createFlameshot({
    exe, spawn, prepare: writeFlameshotTheme, delay, trigger: triggerScreenshot, waitForCapture: waitForScreenshot,
    hide() {
      hidingBar = true;
      if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
    },
    restore() {
      hidingBar = false;
      if (screenshotBarBounds) placeBar(screenshotBarBounds.width, screenshotBarBounds.height);
      screenshotBarBounds = null;
      restoreBar();
    },
    onError(error) {
      store.addNotification({ title: "Screenshot", body: `Flameshot could not start: ${error.message}` });
    },
  });
  return screenshotTool;
}

function openFlameshot() {
  const tool = getScreenshotTool();
  if (!tool) {
    store.addNotification({ title: "Screenshot", body: "Flameshot missing" });
    return false;
  }
  return tool.open();
}

function refreshMain() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.webContents.send("desk-refresh", {});
  }
}

function reportCommandFailure(result) {
  store.addNotification({ title: "Command", body: result.error });
  sendOverlay({ mode: "error" });
  dialog.showMessageBox({
    type: result.code === "denied" ? "warning" : "error",
    title: "OpenFlow Commands",
    message: result.code === "denied" ? "Administrator permission declined" : "Command could not be run",
    detail: result.error,
    buttons: ["OK"],
  }).catch(() => {});
}

const actions = {
  "mic.repair": () => ensureMicrophone(),
  "settings.get": () => publicSettings(),
  // While Settings records a new shortcut, the hook swallows and reports every key.
  "shortcut.recording": (payload) => {
    shortcutRecording = Boolean(payload && payload.active);
    syncChordShortcut(shortcutRecording ? "record" : chordSpec(store.getSettings()));
    return { ok: true };
  },
  "parakeet.download": () => beginModelDownload(),
  "parakeet.gpu.detect": async () => { await gpu.detect(true); return { settings: publicSettings() }; },
  "parakeet.gpu.plan": async () => {
    await gpu.detect(true);
    return gpu.plan(app.getPath("userData"));
  },
  "parakeet.device.switch": async payload => {
    if (payload?.confirmed !== true || !["cpu", "gpu"].includes(payload.device)) throw new Error("Please confirm the device switch first.");
    if (!localSttSelected()) throw new Error("Select Parakeet v3 before switching devices.");
    const userData = app.getPath("userData");
    const installing = payload.device === "gpu" && payload.install === true && !gpu.status(userData).installed;
    if (deviceOperation || gpuSetupActive || (!installing && (speechInUse() || parakeet.getStatus(userData).downloading))) {
      throw new Error("Please finish dictating or downloading the model before switching devices.");
    }
    gpuSetupActive = installing;
    deviceOperation = !installing;
    const deliver = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("gpu-progress", {
        gpu: gpuSetupStatus(userData),
        parakeet: speechModelStatus(userData),
        parakeetDevice: store.getSettings().parakeetDevice,
      });
    };
    try {
      if (payload.device === "gpu") {
        await gpu.detect(true);
        if (!gpu.status(userData).available) throw new Error(gpu.status(userData).reason);
        if (!gpu.status(userData).installed) {
          if (payload.install !== true) throw new Error("Review the downloads and choose Install first.");
          await gpu.install(userData, deliver, { fetchImpl: apiFetch });
        }
        if (installing) {
          deliver();
          // Only device activation needs the speech engine. Keep CPU downloads
          // and measurements running throughout the GPU package transfer.
          while (!quitting && localSttSelected() && (speechInUse() || parakeet.getStatus(userData).downloading)) {
            await new Promise(resolve => setTimeout(resolve, 200));
          }
          if (quitting) return;
          deviceOperation = true;
        }
      }
      await parakeet.pauseBenchmark();
      if (localSttSelected() && payload.device === "cpu" && !parakeet.isModelInstalled(userData)) {
        await parakeet.ensureModelFiles(userData, deliver, { fetchImpl: apiFetch });
      }
      deliver();
      if (localSttSelected() && await parakeet.switchDevice(payload.device, userData, localSttSelected) !== false && localSttSelected()) {
        store.updateSettings({ parakeetDevice: payload.device });
      }
    } finally { deviceOperation = false; gpuSetupActive = false; deliver(); resumeSpeedCheck(); }
    return { settings: publicSettings() };
  },
  "parakeet.gpu.cancel": () => { gpu.cancel(); return { ok: true }; },
  "settings.verifyKey": async () => {
    await ensureApiKeyStatus().validate(true);
    return { settings: publicSettings() };
  },
  "settings.soundVolume": (payload) => {
    if (!Number.isFinite(payload.soundVolume)) throw new Error("Choose a volume between 0 and 100.");
    const { soundVolume } = store.updateSettings({ soundVolume: payload.soundVolume });
    sendBar({ type: "sound-config", soundVolume });
    return { soundVolume };
  },
  "settings.save": async (payload) => {
    const previousCleanupMode = store.getSettings().dictationCleanupMode;
    const previousEngine = store.getSettings().sttEngine;
    const keyWasReady = ensureApiKeyStatus().ready();
    if (payload && Object.prototype.hasOwnProperty.call(payload, "apiKey")) {
      if (dictationCleanup) dictationCleanup.cancel();
      const checked = await ensureApiKeyStatus().save(String(payload.apiKey || "").trim(), writeKey);
      if (!["valid", "missing"].includes(checked.state)) {
        return { settings: publicSettings(), keyError: checked.message.replaceAll("the saved key", "the key") };
      }
    }
    const patch = { noteImproveProvider: "openai", provider: "openai", sttModel: "", ttsModel: "", ttsVoice: "", textModel: "" };
    if (payload && Object.prototype.hasOwnProperty.call(payload, "noteImproveModel")) patch.noteImproveModel = normalizeOpenAIModel(payload.noteImproveModel);
    if (payload && (payload.sttEngine === "parakeet" || payload.sttEngine === "openai")) {
      if (payload.sttEngine === "openai" && !ensureApiKeyStatus().ready()) throw new Error("Save a valid API key before selecting gpt-transcribe.");
      if (payload.sttEngine === "parakeet") {
        const userData = app.getPath("userData");
        if (parakeet.getStatus(userData).downloading || !parakeet.isModelInstalled(userData)) throw new Error("Finish downloading the Parakeet CPU model before selecting Parakeet v3.");
      }
      patch.sttEngine = payload.sttEngine;
    }
    const validShortcuts = ["ctrl+win", "ctrl+space", "ctrl+alt", "custom"];
    if (payload && validShortcuts.includes(payload.dictationShortcut)) {
      patch.dictationShortcut = payload.dictationShortcut;
    }
    if (payload && payload.customShortcut) {
      const custom = normalizeCustom(payload.customShortcut);
      if (custom) patch.customShortcut = custom;
    }
    if (payload && (payload.dictationMode === "hold" || payload.dictationMode === "toggle")) {
      patch.dictationMode = payload.dictationMode;
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "inputDeviceId")) {
      patch.inputDeviceId = normalizeInputId(payload.inputDeviceId);
      patch.inputDeviceLabel = patch.inputDeviceId && typeof payload.inputDeviceLabel === "string" ? payload.inputDeviceLabel.trim().slice(0, 256) : "";
    }
    if (payload && typeof payload.sounds === "boolean") {
      patch.sounds = payload.sounds;
    }
    if (payload && ["light", "dark"].includes(payload.theme)) patch.theme = payload.theme;
    const validFloatingBubble = ["active", "dimmed", "hidden"];
    if (payload && validFloatingBubble.includes(payload.floatingBubble)) {
      patch.floatingBubble = payload.floatingBubble;
    }
    if (payload && Array.isArray(payload.bubbleElements)) {
      const validIds = validBubbleIds();
      const filtered = payload.bubbleElements.filter((id, index, list) => validIds.includes(id) && list.indexOf(id) === index);
      if (filtered.length) patch.bubbleElements = filtered;
    }
    if (payload && typeof payload.voiceNoteButton === "boolean") {
      patch.voiceNoteButton = payload.voiceNoteButton;
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "noteImproveEnabled")) {
      patch.noteImproveEnabled = Boolean(payload.noteImproveEnabled);
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "noteImproveAutoSuggestions")) {
      patch.noteImproveAutoSuggestions = Boolean(payload.noteImproveAutoSuggestions);
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "noteImproveOnboardingDone")) {
      patch.noteImproveOnboardingDone = Boolean(payload.noteImproveOnboardingDone);
    }
    if (payload && payload.noteImproveOnboardingRelease === "1.5.6") {
      patch.noteImproveOnboardingRelease = "1.5.6";
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, "noteImprovePrivacyAck")) {
      patch.noteImprovePrivacyAck = Boolean(payload.noteImprovePrivacyAck);
    }
    if (payload && typeof payload.dictationCleanupEnabled === "boolean") {
      patch.dictationCleanupEnabled = payload.dictationCleanupEnabled;
    }
    if (payload && ["raw", "compact", "polished"].includes(payload.dictationCleanupMode)) {
      patch.dictationCleanupMode = payload.dictationCleanupMode;
    }
    if (!ensureApiKeyStatus().ready()) {
      const keyChanged = payload && Object.prototype.hasOwnProperty.call(payload, "apiKey")
        && ensureApiKeyStatus().status().state !== "unavailable";
      if (keyChanged || Object.prototype.hasOwnProperty.call(patch, "noteImproveEnabled")) patch.noteImproveEnabled = false;
      if (keyChanged || Object.prototype.hasOwnProperty.call(patch, "dictationCleanupEnabled")) patch.dictationCleanupEnabled = false;
    }
    // Turning on gpt-transcribe with a working key (switching to it, or saving the key
    // while it is selected) also turns on Improve Notes and Improve Dictation (Polish).
    const engineAfter = patch.sttEngine || previousEngine;
    const switchedToOpenai = patch.sttEngine === "openai" && previousEngine !== "openai";
    const keyBecameReady = !keyWasReady && ensureApiKeyStatus().ready();
    if (engineAfter === "openai" && ensureApiKeyStatus().ready() && (switchedToOpenai || keyBecameReady)) {
      patch.noteImproveEnabled = true;
      patch.dictationCleanupEnabled = true;
      patch.dictationCleanupMode = "polished";
    }
    if (autostartAvailable && typeof payload?.openAtLogin === "boolean") {
      // Reuse the installer's Run entry. Windows retains its enabled state on updates.
      app.setLoginItemSettings({ name: startupName, path: startupPath, openAtLogin: true, enabled: payload.openAtLogin });
      if (isAutostartEnabled() !== payload.openAtLogin) throw new Error("Windows could not change the Autostart setting.");
    }
    store.updateSettings(patch);
    if (patch.theme) {
      nativeTheme.themeSource = patch.theme;
      mainWindow?.setBackgroundColor(patch.theme === "dark" ? "#181918" : "#faf9f7");
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send("theme-changed", { theme: patch.theme });
    }
    if (!cleanupActive(store.getSettings()) || previousCleanupMode !== store.getSettings().dictationCleanupMode || !ensureApiKeyStatus().ready()) {
      if (dictationCleanup) dictationCleanup.cancel();
    }
    if (patch.sttEngine === "openai") await syncSttEngine();
    else if (patch.sttEngine === "parakeet") {
      syncSttEngine();
      speedBenchmark?.schedule(0);
    }
    const changed = Object.keys(patch);
    if (!changed.length || changed.some(key => !["bubbleElements", "voiceNoteButton", "floatingBubble"].includes(key))) refreshDesk();
    if (patch.dictationShortcut || patch.customShortcut) syncChordShortcut(chordSpec(store.getSettings()));
    applyFloatingBubbleState();
    return { settings: publicSettings(), hotkeyRegistered: true };
  },
  "dictate.toggle": (payload) => {
    if (dictating) endDictate();
    else beginDictate(targetHwnd, payload && payload.source === "symbol" ? "symbol" : "chord");
    return true;
  },
  "bar.mode": (payload) => {
    if (payload && Object.prototype.hasOwnProperty.call(payload, "menuOpen")) {
      barMenuOpen = Boolean(payload.menuOpen);
    }
    if (!payload || !Number.isFinite(payload.width) || !Number.isFinite(payload.height)) return true;
    if (hidingBar) { screenshotBarBounds = { width: payload.width, height: payload.height }; return true; }
    placeBar(payload.width, payload.height);
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      if (!overlayWindow.isVisible()) overlayWindow.showInactive();
      const isHidden = (store && store.getSettings().floatingBubble) === "hidden";
      if (isHidden && !dictating) overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      else overlayWindow.setIgnoreMouseEvents(false);
    }
    return true;
  },
  "note.open": () => openFreshNote(),
  "notes.spawn": (_payload, event) => openFreshNote(senderWindow(event)),
  "notes.openHere": (payload, event) => {
    const id = payload && payload.id ? String(payload.id) : "";
    const sender = senderWindow(event);
    const other = sessionByPad(id);
    if (other && other.win !== sender) {
      rememberNoteWindow(other.win);
      deliverNote(other, padPayload(id));
      revealNote(other.win);
      return { focused: true };
    }
    const session = sessionForWindow(sender);
    if (!session) return { focused: false };
    session.padId = id;
    notePadId = id;
    rememberNoteWindow(session.win);
    deliverNote(session, padPayload(id));
    return { focused: false };
  },
  "notes.bind": (payload, event) => {
    const session = sessionForWindow(senderWindow(event));
    if (session) {
      session.padId = payload && payload.id ? String(payload.id) : "";
      notePadId = session.padId;
    }
    return true;
  },
  "desk.open": () => {
    showMain();
    return true;
  },
  "shot.open": () => openFlameshot(),
  "voicenote.start": (payload) => startVoiceNote(payload && payload.target === "desk" ? "desk" : "note"),
  "voicenote.stop": () => {
    if (dictating && dictateSource === "voicenote") endDictate();
    return true;
  },
  "voicenote.done": (payload) => {
    sendNoteVoice({ type: "done", error: payload && payload.error ? String(payload.error) : "" });
    return true;
  },
  "note.close": (_payload, event) => {
    const win = sessionForWindow(senderWindow(event)) ? sessionForWindow(senderWindow(event)).win : noteWindow;
    if (win && voiceNoteWindow === win && dictating && dictateSource === "voicenote" && voiceNoteTarget === "note") endDictate();
    if (win && !win.isDestroyed()) {
      win.webContents.send("note-reset", {});
      win.close();
    }
    return true;
  },
  "notes.sparkle.history.open": (payload, event) => openNoteHistory(payload || {}, event),
  "notes.sparkle.history.close": () => closeNoteHistory(),
  "notes.sparkle.history.rows": (payload) => {
    const id = String((payload && payload.id) || "");
    return { id, rows: historyRows(id) };
  },
  "desk.pending": () => {
    const value = pendingRefresh;
    pendingRefresh = null;
    return value || {};
  },
  "commands.create": (payload) => {
    const saved = store.createCommand(payload || {});
    try {
      commands.writeScript(commandsDir(), saved);
    } catch (error) {
      store.deleteCommand(saved.id);
      throw error;
    }
    applyFloatingBubbleState();
    refreshMain();
    return saved;
  },
  "commands.save": (payload) => {
    const saved = store.saveCommand(payload || {});
    commands.writeScript(commandsDir(), saved);
    applyFloatingBubbleState();
    refreshMain();
    return saved;
  },
  "commands.delete": (payload) => {
    const removed = store.deleteCommand(payload && payload.id);
    if (removed) commands.removeScript(commandsDir(), removed);
    applyFloatingBubbleState();
    refreshMain();
    return true;
  },
  // Only ever triggered by a click on the bubble element; never run automatically.
  "commands.run": async (payload) => {
    const row = store.getCommand(payload && payload.id);
    if (!row) {
      const result = { ok: false, code: "missing", error: "This command no longer exists." };
      reportCommandFailure(result);
      return result;
    }
    const result = await commands.run(commandsDir(), row);
    if (!result.ok) reportCommandFailure(result);
    return result;
  },
  "pads.list": () => store.listPads(),
  "pads.save": (payload) => {
    const saved = store.savePad(payload || {});
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.webContents.send("desk-refresh", {});
    }
    return saved;
  },
  "pads.delete": (payload) => {
    store.deletePad(payload.id);
    return true;
  },
  "desk.snapshot": () => ({
    session: { ...deskSession },
    settings: publicSettings(),
    history: store.listHistory(),
    pads: store.listPads(),
    commands: store.listCommands(),
    usage: flow.usageReport(store.listHistory()),
    localUsage: flow.localUsageReport(store.listHistory()),
    improveUsage: flow.noteAndDictationUsageReport(store.listAllPadVersions(), [...store.listDictationUsage(), ...legacyDictationUsage(store.listHistory())]),
  }),
  "desk.dismissSetupNotice": name => {
    if (!["parakeet", "apiKey", "parakeetGpu"].includes(name)) return false;
    const dismissed = store.getSettings().setupNoticesDismissed;
    store.updateSettings({ setupNoticesDismissed: { ...dismissed, [name]: true } });
    return true;
  },
  "dictionary.save": (payload) => store.upsertDictionary(payload),
  "dictionary.delete": (payload) => store.deleteDictionary(payload.phrase),
  "history.update": (payload) => store.updateHistory(payload.id, payload.patch || {}),
  "history.delete": (payload) => store.deleteHistory(payload.id),
  "notes.sparkle.improve": (payload) => ensureNoteSparkle().improve(payload || {}),
  "notes.sparkle.apply": (payload) => ensureNoteSparkle().applyPreview(payload || {}),
  "notes.sparkle.undo": (payload) => ensureNoteSparkle().undo(payload || {}),
  "notes.sparkle.cancel": (payload) => ensureNoteSparkle().cancel(payload && payload.id),
  "notes.sparkle.suggest": (payload) => ensureNoteSparkle().suggest(payload || {}),
  "notes.sparkle.cached": (payload) => ensureNoteSparkle().cached(payload || {}),
  "notes.save": (payload) => store.saveNote(payload),
  "notes.versions": (payload) => store.listNoteVersions(payload.id),
  "notes.delete": (payload) => store.deleteNote(payload.id),
  "corrections.add": (payload) => store.addCorrection(payload),
  "corrections.delete": (payload) => store.deleteCorrection(payload.id),
  "automations.save": (payload) => store.saveAutomation(payload),
  "automations.delete": (payload) => store.deleteAutomation(payload.id),
  "notifications.add": (payload) => store.addNotification({
    title: payload.title || "Feedback",
    body: payload.body || "",
  }),
  "clipboard.copy": (payload) => {
    clipboard.writeText(String(payload.text || ""));
    return true;
  },
  "speech.captureDone": async (payload) => {
    const id = payload?.captureId;
    if (pendingCaptures.has(id) && id === captureId) {
      dictating = false;
      dictateSource = "";
    }
    await releaseSpeechSession(payload?.token);
    pendingCaptures.delete(id);
    resumeSpeedCheck();
    return true;
  },
  "speech.session": (payload) => openSpeechSession(payload),
  "speech.part": (payload) => {
    const session = speechSessions.get(payload.token);
    if (!session) throw new Error("Recording session expired.");
    if (session.failed || session.finishing) return false;
    const bytes = audioBytes(payload.audio);
    if (bytes.length < 45) return true;
    const mime = payload.mime || "audio/wav";
    const filename = payload.filename || (String(mime).includes("wav") ? "recording.wav" : "recording.webm");
    const sttEngine = store.getSettings().sttEngine === "openai" ? "openai" : "parakeet";
    session.sttEngine = sttEngine;
    session.pending = session.pending.then(async () => {
      if (session.failed) return;
      try {
        if (sttEngine === "parakeet") {
          const result = await parakeet.transcribeWav(bytes, app.getPath("userData"));
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("model-install-progress", speechModelStatus());
          if (result.text) session.texts.push(result.text);
          if (result.text && session.voice) liveVoiceText(result.text);
          if (result.language) session.language = result.language;
        } else {
          const body = await providers.postTranscription(apiFetch, () => providers.transcriptionRequest({
            provider: "openai",
            apiKey: readKey(),
            audio: bytes,
            mime,
            filename,
          }));
          const text = providers.parseTranscription(body);
          const language = providers.detectedLanguage(body);
          if (text) session.texts.push(text);
          if (text && session.voice) liveVoiceText(text);
          if (language) session.language = language;
        }
      } catch (error) {
        session.failed = error instanceof Error ? error : new Error(String(error));
      }
    });
    return true;
  },
  "speech.finish": (payload) => {
    const session = speechSessions.get(payload.token);
    if (!session || session.finishing) throw new Error("Recording session expired.");
    session.finishing = true;
    return enqueueSpeech(async () => {
      try {
        await session.pending;
        if (session.failed) throw session.failed;
        const raw = audio.joinTranscripts(session.texts);
        if (!raw) return { empty: true, text: "" };
        const prepared = flow.prepareTranscript(raw, library());

        if (session.voice && prepared.text) sendNoteVoice({ type: "final", text: prepared.text });
        return await commitTranscript(raw, prepared, {
          appName: session.voice ? "Voice note" : payload.appName,
          url: payload.url,
          durationMs: payload.durationMs || 0,
          language: session.language,
          sttEngine: session.sttEngine,
          targetHwnd: session.targetHwnd,
          paste: !session.voice,
          overlay: false,
        });
      } finally {
        speechSessions.delete(payload.token);
        resumeSpeedCheck();
      }
    });
  },
  "file.export": async () => {
    const choice = await dialog.showSaveDialog(mainWindow, {
      title: "Export OpenFlow",
      defaultPath: "openflow-export.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (choice.canceled || !choice.filePath) return { canceled: true };
    fs.writeFileSync(choice.filePath, JSON.stringify(store.snapshot(), null, 2));
    return { canceled: false, filePath: choice.filePath };
  },
  "file.import": async () => {
    const choice = await dialog.showOpenDialog(mainWindow, {
      title: "Import local data",
      filters: [{ name: "JSON", extensions: ["json"] }],
      properties: ["openFile"],
    });
    if (choice.canceled || !choice.filePaths[0]) return { canceled: true };
    const parsed = JSON.parse(fs.readFileSync(choice.filePaths[0], "utf8"));
    if (parsed && parsed.settings) delete parsed.settings.apiKey;
    if (parsed) delete parsed.apiKey;
    store.replaceAll(parsed);
    return { canceled: false };
  },
};

function ipcFloat32(samples) {
  if (samples instanceof Float32Array) return samples;
  if (ArrayBuffer.isView(samples)) return Float32Array.from(samples);
  if (Array.isArray(samples)) return Float32Array.from(samples);
  if (samples && Array.isArray(samples.data)) return Float32Array.from(samples.data);
  return new Float32Array(0);
}

ipcMain.handle("audio-codec", (_event, payload) => {
  const body = payload || {};
  if (body.op === "flush") return audio.flushSampleCount(body.sampleRate);
  const samples = ipcFloat32(body.samples);
  if (body.op === "audible") return audio.audible(samples, body.sampleRate);
  if (body.op === "slices" || body.op === "pack") {
    const loud = audio.audible(samples, body.sampleRate);
    if (body.op === "pack" && !loud && !body.force) return { audible: false, slices: [] };
    const slices = audio.wavSlices(samples, body.sampleRate).map((part) => Uint8Array.from(part));
    if (body.op === "pack") return { audible: loud, slices };
    return slices;
  }
  throw new Error("Unknown action.");
});

ipcMain.handle("dispatch", async (event, action, payload) => {
  const handler = actions[action];
  if (!handler) throw new Error("Unknown action.");
  try {
    return await handler(payload || {}, event);
  } catch (error) {
    store.addNotification({ title: "Error", body: error.message || "Unknown error" });
    if (!String(action).startsWith("speech.")) sendOverlay({ mode: "hidden" });
    throw error;
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => showMain());
  app.whenReady().then(async () => {
    const allowMedia = (_contents, permission) => permission === "media" || permission === "microphone" || permission === "audioCapture";
    session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowMedia(null, permission));
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(allowMedia(null, permission));
    });
    if (typeof session.defaultSession.setDevicePermissionHandler === "function") {
      session.defaultSession.setDevicePermissionHandler((details) => details.deviceType === "microphone" || details.deviceType === "audio");
    }
    store = createStore(path.join(app.getPath("userData"), "openflow.json"));
    await gpu.detect();
    if (store.getSettings().parakeetDevice === "gpu" && (!gpu.status(app.getPath("userData")).available || !gpu.status(app.getPath("userData")).installed)) store.updateSettings({ parakeetDevice: "cpu" });
    parakeet.configureDevice(store.getSettings().parakeetDevice);
    setupSpeedChecks();

    nativeTheme.themeSource = store.getSettings().theme === "light" ? "light" : "dark";
    ensureCommandsScripts();
    applyFloatingBubbleState();
    createWindows();
    if (process.env.OPENFLOW_SMOKE !== "1") getScreenshotTool()?.warm();
    ensureApiKeyStatus().validate().catch(() => {});
    createTray();
    watchPointer();
    // Heavy work starts after the window is up and one step at a time, so the first
    // launch (often right after installing) stays responsive on slower laptops:
    // shortcut hook (~1 s CPU), microphone check (~3 s), offline model (~5 s, 700 MB).
    // Dictating earlier still works; the model then loads on first use.
    setTimeout(startChord, 600);
    setTimeout(() => { ensureMicrophone().catch(() => {}); }, 4000);
    setTimeout(warmSttAtStartup, 9000);
  });
}

app.on("before-quit", () => {
  quitting = true;
  speedBenchmark?.dispose().catch(() => {});
  parakeet.cancelBenchmark().catch(() => {});
  parakeet.cancelDownload();
  gpu.cancel();
  parakeet.stopBackground();
  screenshotTool?.dispose();
  if (pointerTimer) clearInterval(pointerTimer);
  stopChord();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {});
