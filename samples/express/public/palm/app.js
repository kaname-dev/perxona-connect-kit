/**
 * Palm Companion — AR手のひらアシスタント
 *
 * - Minimal AR UI with Google Material Symbols
 * - Manual palm-tilt calibration (zeroes current hand orientation)
 * - Continuous live voice conversation (pauses mic while speaking, auto-resumes after)
 * - No auto-greeting on launch; speaks only when the user talks/types
 * - ElevenLabs TTS (`POST /api/tts` + `presentWithAudio`) with Perxona TTS fallback
 */

/** @typedef {import('@perxona/presenter-types').PresenterStatusEvent} PresenterStatusEvent */

// ── DOM refs ───────────────────────────────────────────────────────────────

/** @type {HTMLElement & import('@perxona/presenter-types').IPresentationWidget} */
let presenter = document.getElementById("presenter");
const stage = document.getElementById("stage");
const cameraVideo = /** @type {HTMLVideoElement} */ (
  document.getElementById("camera-video")
);
const avatarLayer = document.getElementById("avatar-layer");
const avatarRig = document.getElementById("avatar-rig");
const palmShadow = document.getElementById("palm-shadow");
const palmGuide = document.getElementById("palm-guide");
const toastEl = document.getElementById("toast");

const topLeftActions = document.getElementById("top-left-actions");
const menuBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("menu-btn")
);
const topActions = document.getElementById("top-actions");
const placeBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("place-btn")
);
const placeIcon = document.getElementById("place-icon");
const newChatBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("new-chat-btn")
);
const tutorialOverlay = document.getElementById("tutorial-overlay");
const tutorialTitle = document.getElementById("tutorial-title");
const tutorialSteps = document.getElementById("tutorial-steps");
const tutorialCloseBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("tutorial-close-btn")
);
const calibrateBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("calibrate-btn")
);
const drawerBackdrop = document.getElementById("drawer-backdrop");
const historyDrawer = document.getElementById("history-drawer");
const drawerBackBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("drawer-back-btn")
);
const drawerCloseBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("drawer-close-btn")
);
const drawerTitle = document.getElementById("drawer-title");
const drawerListView = document.getElementById("drawer-list-view");
const sessionListEl = document.getElementById("session-list");
const drawerEmptyEl = document.getElementById("drawer-empty");
const drawerDetailView = document.getElementById("drawer-detail-view");
const detailMessagesEl = document.getElementById("detail-messages");
const cameraFlipBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("camera-flip-btn")
);
const endSessionBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("end-session-btn")
);

const startOverlay = document.getElementById("start-overlay");
const startBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("start-btn")
);
const startHint = document.getElementById("start-hint");

const chatHud = document.getElementById("chat-hud");
const chatLog = document.getElementById("chat-log");
const voicePill = document.getElementById("voice-pill");
const voiceBars = Array.from(document.querySelectorAll("#voice-bars i"));
const voicePillLabel = document.getElementById("voice-pill-label");
const chatForm = /** @type {HTMLFormElement} */ (
  document.getElementById("chat-form")
);
const chatInput = /** @type {HTMLInputElement} */ (
  document.getElementById("chat-input")
);
const sendBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("send-btn")
);
const micBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("mic-btn")
);
const micIcon = document.getElementById("mic-icon");
const stopBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("stop-btn")
);

// ── Constants ──────────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const ALLOWED_PRESENTER_HOSTS = new Set(["cdn.perxona.ai", ...LOCAL_HOSTS]);

const MEDIAPIPE_VERSION = "0.10.18";
const MEDIAPIPE_BUNDLE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/vision_bundle.mjs`;
const MEDIAPIPE_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const RIG_WIDTH = 320;
const RIG_HEIGHT = 480;
const RIG_ANCHOR_X = RIG_WIDTH * 0.5;
const RIG_ANCHOR_Y = RIG_HEIGHT * 0.76;
const PALM_LOST_GRACE_MS = 220;

const BASE_ORBIT = {
  target: { bone: "hips" },
  distance: 3.15,
  yaw: 0,
  pitch: 12,
  roll: 0,
  fov: 38,
};
const ORBIT_MIN_INTERVAL_MS = 45;

const CREDIT_EXHAUSTED_CODE = 1003;
const NO_SUBSCRIPTION_CODE = 14005;
const MAX_HISTORY_TURNS = 20;

// ── App state ──────────────────────────────────────────────────────────────

let appConfig = null;
let selectedTarget = null;
let presenterEngineReady = false;
let presenterReady = false;
let isLaunching = false;
let isAwaitingReply = false;
let isSpeaking = false;

// Live voice conversation state
let liveVoiceEnabled = false;
let isListening = false;
let resumeMicTimer = null;
const isJaUi = (navigator.language || "").toLowerCase().startsWith("ja");
const UI = isJaUi
  ? {
      title: "手のひらアシスタント",
      desc: "手のひらをかざして、そのまま話しかけてください。",
      readyBtn: "タップして開始",
      hint: "映像は端末内のみで処理されます",
      placeholder: "話しかけるか入力…",
      listening: "聞いています…",
      transcribing: "音声を認識中…",
      thinking: "考え中…",
      guide: "手のひらをカメラに向けてください",
    }
  : {
      title: "Palm Companion",
      desc: "Hold up your palm and just start talking.",
      readyBtn: "Tap to Start",
      hint: "Camera is processed locally on your device",
      placeholder: "Speak or type…",
      listening: "Listening…",
      transcribing: "Transcribing…",
      thinking: "Thinking…",
      guide: "Show your palm to the camera",
    };

// Apply UI language on load (Japanese for ja* devices, English otherwise)
document.documentElement.lang = isJaUi ? "ja" : "en";
const startTitleEl = document.querySelector(".start-title");
const startDescEl = document.querySelector(".start-desc");
const startHintEl = document.getElementById("start-hint");
const guideLabelEl = document.querySelector("#palm-guide p");
if (startTitleEl) startTitleEl.textContent = UI.title;
if (startDescEl) startDescEl.textContent = UI.desc;
if (startHintEl) startHintEl.textContent = UI.hint;
if (guideLabelEl) guideLabelEl.textContent = UI.guide;
chatInput.placeholder = UI.placeholder;

// Static markup strings (index.html is authored in Japanese; swap for English devices)
if (!isJaUi) {
  const staticEn = [
    ["#stage", "aria-label", "AR avatar display area"],
    [".palm-guide-pill", "text", UI.guide],
    ["#menu-btn", "aria-label", "Chat history"],
    ["#menu-btn", "title", "Chat history"],
    ["#place-btn", "aria-label", "Fix avatar in space"],
    ["#place-btn", "title", "Fix in space / follow palm"],
    ["#calibrate-btn", "aria-label", "Calibrate tilt"],
    ["#calibrate-btn", "title", "Reset to current hand angle"],
    ["#camera-flip-btn", "aria-label", "Switch camera"],
    ["#camera-flip-btn", "title", "Switch camera"],
    ["#end-session-btn", "aria-label", "End session"],
    ["#end-session-btn", "title", "End session"],
    ["#new-chat-btn", "aria-label", "New chat"],
    ["#new-chat-btn", "title", "Start a new session"],
    [".start-title", "text", UI.title],
    [".start-desc", "text", UI.desc],
    ["#start-btn", "text", "Preparing…"],
    ["#start-hint", "text", UI.hint],
    ["#chat-hud", "aria-label", "Conversation panel"],
    ["#voice-pill-label", "text", UI.listening],
    ["#mic-btn", "aria-label", "Toggle live voice chat"],
    ["#mic-btn", "title", "Live voice chat ON/OFF"],
    ["#chat-input", "placeholder", UI.placeholder],
    ["#stop-btn", "aria-label", "Stop speaking"],
    ["#stop-btn", "title", "Stop speaking"],
    ["#send-btn", "aria-label", "Send"],
    ["#send-btn", "title", "Send"],
    ["#tutorial-title", "text", "Quick Guide"],
    ["#tutorial-close-btn", "text", "Got it"],
    ["#drawer-back-btn", "aria-label", "Back"],
    ["#drawer-title", "text", "Chat History"],
    ["#drawer-close-btn", "aria-label", "Close"],
    ["#drawer-empty", "text", "No conversations yet"],
    ["#history-drawer", "aria-label", "Chat history"],
  ];
  for (const [selector, prop, value] of staticEn) {
    const el = document.querySelector(selector);
    if (!el) continue;
    if (prop === "text") el.textContent = value;
    else el.setAttribute(prop, value);
  }
}

let speechLang = isJaUi ? "ja-JP" : "en-US"; // auto-follows spoken language

// Camera, AR & calibration state
let cameraStream = null;
let facingMode = "environment";
let handLandmarker = null;
let arTrackingEnabled = false;
let trackingRafId = null;
let frameCounter = 0;
let lastVideoTime = -1;
let lastPalmSeenAt = 0;
let palmVisible = false;
let lastOrbitSentAt = 0;
let lastOrbitValues = { yaw: BASE_ORBIT.yaw, pitch: BASE_ORBIT.pitch, roll: 0 };

// Raw hand orientation & manual calibration zero-point
let lastRawOrbit = null;
let calibrationOffset = { yaw: 0, pitch: 0, roll: 0 };
let deviceRollDeg = 0; // phone's horizontal tilt from DeviceOrientationEvent
let deviceAlphaDeg = null;
let deviceBetaDeg = null;
let orientationListening = false;
let toastTimer = null;

/** @type {{ role: "user" | "assistant", text: string }[]} */
const chatHistory = [];

// ── Math & One Euro Filter ─────────────────────────────────────────────────

const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const RAD_TO_DEG = 180 / Math.PI;

class LowPassFilter {
  constructor() {
    this.initialized = false;
    this.hatX = 0;
  }
  reset() {
    this.initialized = false;
  }
  filter(x, alpha) {
    if (!this.initialized) {
      this.initialized = true;
      this.hatX = x;
      return x;
    }
    this.hatX = alpha * x + (1 - alpha) * this.hatX;
    return this.hatX;
  }
}

class OneEuroFilter {
  constructor({ minCutoff = 1.4, beta = 0.04, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xFilter = new LowPassFilter();
    this.dxFilter = new LowPassFilter();
    this.lastTime = null;
  }
  reset() {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTime = null;
  }
  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(x, timestampMs) {
    if (this.lastTime === null) {
      this.lastTime = timestampMs;
      return this.xFilter.filter(x, 1);
    }
    const dt = Math.max((timestampMs - this.lastTime) / 1000, 1 / 120);
    this.lastTime = timestampMs;
    const dx = this.xFilter.initialized ? (x - this.xFilter.hatX) / dt : 0;
    const edX = this.dxFilter.filter(dx, this.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edX);
    return this.xFilter.filter(x, this.alpha(cutoff, dt));
  }
}

const poseFilters = {
  x: new OneEuroFilter({ minCutoff: 1.8, beta: 0.06 }),
  y: new OneEuroFilter({ minCutoff: 1.8, beta: 0.06 }),
  scale: new OneEuroFilter({ minCutoff: 1.2, beta: 0.03 }),
  yaw: new OneEuroFilter({ minCutoff: 1.2, beta: 0.02 }),
  pitch: new OneEuroFilter({ minCutoff: 1.2, beta: 0.02 }),
  roll: new OneEuroFilter({ minCutoff: 1.2, beta: 0.02 }),
};

function resetPoseFilters() {
  Object.values(poseFilters).forEach((f) => f.reset());
}

// ── UI helpers ─────────────────────────────────────────────────────────────

function showToast(text, durationMs = 1600) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
    toastTimer = null;
  }, durationMs);
}

function appendMessage(role, text) {
  const li = document.createElement("li");
  li.className = `msg msg--${role}`;
  li.textContent = text;
  chatLog.append(li);
  chatLog.scrollTop = chatLog.scrollHeight;
  recordSessionMessage(role, text);
}

function canChat() {
  return Boolean(appConfig && !appConfig.mock);
}

function updateVoiceBars(rms) {
  const level = clamp((rms - 0.008) / 0.08, 0, 1);
  const weights = [0.55, 0.85, 1.0, 0.85, 0.55];
  for (let i = 0; i < voiceBars.length; i++) {
    const jitter = 0.8 + Math.random() * 0.4;
    const h = 4 + Math.round(level * weights[i] * jitter * 12);
    voiceBars[i].style.height = `${clamp(h, 4, 16)}px`;
  }
}

function syncControls() {
  const busy = isAwaitingReply || isSpeaking || isTranscribing;
  chatInput.disabled = busy || !canChat();
  sendBtn.disabled = busy || !canChat();
  stopBtn.hidden = !isSpeaking;

  micBtn.classList.toggle("is-live", liveVoiceEnabled && !isListening);
  micBtn.classList.toggle("is-listening", isListening);
  micIcon.textContent = liveVoiceEnabled ? "mic" : "mic_off";

  if (isListening) {
    voicePill.hidden = false;
    voicePill.className = "voice-pill is-recording";
    voicePillLabel.textContent = UI.listening;
  } else if (isTranscribing) {
    voicePill.hidden = false;
    voicePill.className = "voice-pill is-processing";
    voicePillLabel.textContent = UI.transcribing;
  } else if (isAwaitingReply) {
    voicePill.hidden = false;
    voicePill.className = "voice-pill is-processing";
    voicePillLabel.textContent = UI.thinking;
  } else {
    voicePill.hidden = true;
    voicePill.className = "voice-pill";
  }
}

function setSpeaking(speaking) {
  isSpeaking = speaking;
  if (!speaking) {
    clearSpeakFailsafe();
    // Brief cooldown after avatar finishes speaking so tail echo isn't captured
    micCooldownUntil = Date.now() + 450;
  }
  syncControls();
}

// If ALL_PERFORMANCE_FINISHED never arrives, release the speaking lock anyway
// so the mic (and the Send button) can never stay stuck off.
let speakFailsafeTimer = null;
function clearSpeakFailsafe() {
  if (speakFailsafeTimer) {
    clearTimeout(speakFailsafeTimer);
    speakFailsafeTimer = null;
  }
}
function armSpeakFailsafe(text) {
  clearSpeakFailsafe();
  const ms = clamp(2000 + text.length * 280, 4000, 30000);
  speakFailsafeTimer = setTimeout(() => {
    speakFailsafeTimer = null;
    if (isSpeaking) setSpeaking(false);
  }, ms);
}

function setAwaitingReply(awaiting) {
  isAwaitingReply = awaiting;
  syncControls();
}

// ── Network helper ─────────────────────────────────────────────────────────

async function request(path, body) {
  const res = await fetch(
    path,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (Array.isArray(data.detail) ? data.detail[0]?.msg : data.detail) ??
      data.details ??
      data.error ??
      res.statusText;
    throw Object.assign(new Error(message), { status: res.status, data });
  }
  return data;
}

function requireTrustedPresenterUrl(raw) {
  const url = new URL(raw, document.baseURI);
  const { hostname, protocol } = url;
  const refused = `Refusing presenter engine from ${protocol}//${hostname}`;
  if (!ALLOWED_PRESENTER_HOSTS.has(hostname)) {
    throw new Error(`${refused}: host not in ALLOWED_PRESENTER_HOSTS`);
  }
  const local = LOCAL_HOSTS.has(hostname) && protocol === "http:";
  if (protocol !== "https:" && !local) {
    throw new Error(`${refused}: must load over https`);
  }
  return url.href;
}

async function loadPresenterEngine(url) {
  const src = requireTrustedPresenterUrl(url);
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.type = "module";
    script.src = src;
    script.onload = resolve;
    script.onerror = () =>
      reject(new Error(`Presenter engine failed to load: ${url}`));
    document.head.append(script);
  });
}

// ── Camera & MediaPipe Hand Landmarker ─────────────────────────────────────

async function startCamera(mode = facingMode) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      isJaUi
        ? "このブラウザはカメラに対応していません"
        : "This browser doesn't support camera access",
    );
  }

  stopCamera();

  const constraints = {
    video: {
      facingMode: { ideal: mode },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  };

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: false,
    });
  }

  cameraStream = stream;
  const trackSettings = stream.getVideoTracks()[0]?.getSettings?.() ?? {};
  facingMode = trackSettings.facingMode === "user" ? "user" : mode;

  cameraVideo.srcObject = stream;
  cameraVideo.classList.toggle("is-mirrored", facingMode === "user");
  await cameraVideo.play();
  cameraVideo.classList.add("is-active");
  cameraFlipBtn.hidden = false;
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  cameraVideo.srcObject = null;
  cameraVideo.classList.remove("is-active");
}

async function initHandLandmarker() {
  if (handLandmarker) return handLandmarker;

  const vision = await import(MEDIAPIPE_BUNDLE_URL);
  const filesetResolver = await vision.FilesetResolver.forVisionTasks(
    MEDIAPIPE_WASM_URL,
  );

  const baseOptions = { modelAssetPath: HAND_MODEL_URL };
  try {
    handLandmarker = await vision.HandLandmarker.createFromOptions(
      filesetResolver,
      {
        baseOptions: { ...baseOptions, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      },
    );
  } catch {
    handLandmarker = await vision.HandLandmarker.createFromOptions(
      filesetResolver,
      {
        baseOptions: { ...baseOptions, delegate: "CPU" },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      },
    );
  }
  return handLandmarker;
}

function landmarkToScreen(lm, vw, vh, cw, ch, mirrored) {
  const scale = Math.max(cw / vw, ch / vh);
  const renderedW = vw * scale;
  const renderedH = vh * scale;
  const offsetX = (cw - renderedW) / 2;
  const offsetY = (ch - renderedH) / 2;
  const nx = mirrored ? 1 - lm.x : lm.x;
  return {
    x: nx * renderedW + offsetX,
    y: lm.y * renderedH + offsetY,
  };
}

function isHandOpen(landmarks) {
  const wrist = landmarks[0];
  const pairs = [
    [8, 5],
    [12, 9],
    [16, 13],
    [20, 17],
  ];
  let extendedCount = 0;
  for (const [tipIdx, mcpIdx] of pairs) {
    const tip = landmarks[tipIdx];
    const mcp = landmarks[mcpIdx];
    const tipDist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    const mcpDist = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    if (tipDist > mcpDist * 1.16) extendedCount++;
  }
  return extendedCount >= 3;
}

/**
 * Compute raw 3D hand orientation angles (in degrees) from worldLandmarks.
 * Calibration offset is subtracted afterwards so any natural hand pose can be zeroed.
 */
function computeRawHandOrbit(worldLandmarks, mirrored) {
  const w0 = worldLandmarks[0];
  const w5 = worldLandmarks[5];
  const w9 = worldLandmarks[9];
  const w17 = worldLandmarks[17];

  const signX = mirrored ? -1 : 1;

  // Across-palm vector (normalized to always point left -> right on screen)
  let ux = (w17.x - w5.x) * signX;
  let uy = w17.y - w5.y;
  let uz = w17.z - w5.z;
  if (ux < 0) {
    ux = -ux;
    uy = -uy;
    uz = -uz;
  }
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u = { x: ux / uLen, y: uy / uLen, z: uz / uLen };

  // Along-palm vector (wrist -> middle MCP)
  const vx = (w9.x - w0.x) * signX;
  const vy = w9.y - w0.y;
  const vz = w9.z - w0.z;
  const vLen = Math.hypot(vx, vy, vz) || 1;
  const v = { x: vx / vLen, y: vy / vLen, z: vz / vLen };

  // Palm normal facing camera (nz <= 0)
  let nx = u.y * v.z - u.z * v.y;
  let ny = u.z * v.x - u.x * v.z;
  let nz = u.x * v.y - u.y * v.x;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;
  if (nz > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  const yaw = Math.atan2(nx, -nz) * RAD_TO_DEG * 0.35;
  const pitch = Math.asin(clamp(-ny, -0.95, 0.95)) * RAD_TO_DEG * 0.6;
  const roll = Math.atan2(u.y, u.x) * RAD_TO_DEG * 0.85;

  return { yaw, pitch, roll };
}

function applyCameraOrbit(yaw, pitch, roll, now) {
  if (!presenterReady || typeof presenter.setCameraOrbit !== "function") return;
  if (now - lastOrbitSentAt < ORBIT_MIN_INTERVAL_MS) return;

  const delta =
    Math.abs(yaw - lastOrbitValues.yaw) +
    Math.abs(pitch - lastOrbitValues.pitch) +
    Math.abs(roll - lastOrbitValues.roll);
  if (delta < 0.6) return;

  lastOrbitSentAt = now;
  lastOrbitValues = { yaw, pitch, roll };

  try {
    presenter.setCameraOrbit({
      target: BASE_ORBIT.target,
      distance: BASE_ORBIT.distance,
      yaw: Number(yaw.toFixed(1)),
      pitch: Number(pitch.toFixed(1)),
      roll: Number(roll.toFixed(1)),
      fov: BASE_ORBIT.fov,
    });
  } catch (err) {
    console.debug("[Palm] setCameraOrbit skipped:", err);
  }
}

function applyDefault3DOrbit() {
  if (!presenterReady || typeof presenter.setCameraOrbit !== "function") return;
  lastOrbitValues = {
    yaw: BASE_ORBIT.yaw,
    pitch: BASE_ORBIT.pitch,
    roll: BASE_ORBIT.roll,
  };
  try {
    presenter.setCameraOrbit({ ...BASE_ORBIT });
  } catch {
    presenter.updateCameraAngle?.("fullbody");
  }
}

let orientationPermissionPending = null;

// Must be called synchronously inside a user gesture (tap) on iOS Safari.
function requestOrientationAccess() {
  if (orientationListening || typeof DeviceOrientationEvent === "undefined") {
    return Promise.resolve(orientationListening);
  }
  if (orientationPermissionPending) return orientationPermissionPending;
  const needsPermission =
    typeof DeviceOrientationEvent.requestPermission === "function";
  const permissionPromise = needsPermission
    ? DeviceOrientationEvent.requestPermission()
    : Promise.resolve("granted");
  orientationPermissionPending = permissionPromise
    .then((perm) => {
      if (perm !== "granted") return false;
      attachOrientationListener();
      return true;
    })
    .catch((err) => {
      console.debug("[Palm] DeviceOrientation permission failed:", err);
      return false;
    })
    .finally(() => {
      orientationPermissionPending = null;
    });
  return orientationPermissionPending;
}

function attachOrientationListener() {
  if (orientationListening) return;
  try {
    window.addEventListener("deviceorientation", (e) => {
      if (typeof e.gamma === "number" && !Number.isNaN(e.gamma)) {
        // Smooth phone horizontal tilt (gamma: left/right roll in portrait)
        const g = clamp(e.gamma, -45, 45);
        deviceRollDeg = deviceRollDeg * 0.8 + g * 0.2;
      }
      if (typeof e.alpha === "number" && !Number.isNaN(e.alpha)) {
        deviceAlphaDeg = e.alpha;
      }
      if (typeof e.beta === "number" && !Number.isNaN(e.beta)) {
        deviceBetaDeg = e.beta;
      }
      if (placementMode === "surface") {
        if (surfaceAnchorDir === null && deviceAlphaDeg !== null && deviceBetaDeg !== null) {
          captureSurfaceGyroAnchor();
        }
        if (!isHoldingAvatar) renderSurfaceAvatar();
      }
    });
    orientationListening = true;
  } catch (err) {
    console.debug("[Palm] DeviceOrientation unavailable:", err);
  }
}

function calibrateNow() {
  if (lastRawOrbit) {
    calibrationOffset = {
      yaw: lastRawOrbit.yaw,
      pitch: lastRawOrbit.pitch,
      roll: lastRawOrbit.roll - deviceRollDeg,
    };
  } else {
    calibrationOffset = { yaw: 0, pitch: 0, roll: 0 };
  }
  poseFilters.yaw.reset();
  poseFilters.pitch.reset();
  poseFilters.roll.reset();
  applyDefault3DOrbit();
  showToast(isJaUi ? "傾きをリセットしました" : "Orientation reset");
}

calibrateBtn.addEventListener("click", calibrateNow);

function setPalmVisible(visible) {
  if (palmVisible === visible) return;
  palmVisible = visible;
  avatarRig.classList.toggle("is-visible", visible);
  palmGuide.hidden = !arTrackingEnabled || visible;
}

function setArTrackingMode(enabled) {
  arTrackingEnabled = enabled && Boolean(cameraStream && handLandmarker);
  avatarLayer.classList.toggle("is-ar", arTrackingEnabled);
  avatarLayer.classList.toggle("is-fixed", !arTrackingEnabled);

  if (arTrackingEnabled) {
    resetPoseFilters();
    palmVisible = false;
    avatarRig.classList.remove("is-visible");
    palmGuide.hidden = false;
    startTrackingLoop();
  } else {
    stopTrackingLoop();
    palmGuide.hidden = true;
    avatarRig.style.transform = "";
    palmShadow.style.transform = "translateX(-50%)";
    applyDefault3DOrbit();
  }
}

function startTrackingLoop() {
  if (trackingRafId !== null) return;
  frameCounter = 0;
  lastVideoTime = -1;

  const tick = (now) => {
    trackingRafId = requestAnimationFrame(tick);
    if (placementMode === "surface") return;
    if (!arTrackingEnabled || !handLandmarker || cameraVideo.readyState < 2) {
      return;
    }

    frameCounter++;
    if (frameCounter % 2 !== 0) return;

    const videoTime = cameraVideo.currentTime;
    if (videoTime === lastVideoTime) return;
    lastVideoTime = videoTime;

    const result = handLandmarker.detectForVideo(cameraVideo, now);
    const landmarks = result?.landmarks?.[0];
    const worldLandmarks = result?.worldLandmarks?.[0];

    if (landmarks && isHandOpen(landmarks)) {
      const vw = cameraVideo.videoWidth;
      const vh = cameraVideo.videoHeight;
      const rect = stage.getBoundingClientRect();
      const cw = rect.width;
      const ch = rect.height;
      const mirrored = facingMode === "user";

      const p0 = landmarkToScreen(landmarks[0], vw, vh, cw, ch, mirrored);
      const p5 = landmarkToScreen(landmarks[5], vw, vh, cw, ch, mirrored);
      const p17 = landmarkToScreen(landmarks[17], vw, vh, cw, ch, mirrored);

      const rawFootX = (p0.x + p5.x + p17.x) / 3;
      const rawFootY = (p0.y + p5.y + p17.y) / 3;

      const palmWidthPx = Math.hypot(p5.x - p17.x, p5.y - p17.y);
      const rawScale = clamp((palmWidthPx * 2.2) / RIG_WIDTH, 0.38, 1.9);

      if (!palmVisible) resetPoseFilters();

      const x = poseFilters.x.filter(rawFootX, now);
      const y = poseFilters.y.filter(rawFootY, now);
      const scale = poseFilters.scale.filter(rawScale, now);

      const tx = x - RIG_ANCHOR_X;
      const ty = y - RIG_ANCHOR_Y;
      avatarRig.style.transform =
        `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) ` +
        `scale(${scale.toFixed(3)})`;

      if (worldLandmarks) {
        const raw = computeRawHandOrbit(worldLandmarks, mirrored);
        lastRawOrbit = raw;

        const targetYaw = clamp(raw.yaw - calibrationOffset.yaw, -22, 22);
        const targetPitch = clamp(
          BASE_ORBIT.pitch + (raw.pitch - calibrationOffset.pitch),
          -6,
          44,
        );
        const targetRoll = clamp(
          raw.roll - deviceRollDeg - calibrationOffset.roll,
          -35,
          35,
        );

        const yaw = poseFilters.yaw.filter(targetYaw, now);
        const pitch = poseFilters.pitch.filter(targetPitch, now);
        const roll = poseFilters.roll.filter(targetRoll, now);

        applyCameraOrbit(yaw, pitch, roll, now);

        const shadowScaleY = clamp(0.65 + (pitch / 50) * 0.65, 0.55, 1.35);
        palmShadow.style.transform = `translateX(-50%) scaleY(${shadowScaleY.toFixed(2)})`;
      }

      lastPalmSeenAt = now;
      setPalmVisible(true);
    } else if (palmVisible && now - lastPalmSeenAt > PALM_LOST_GRACE_MS) {
      setPalmVisible(false);
    }
  };

  trackingRafId = requestAnimationFrame(tick);
}

function stopTrackingLoop() {
  if (trackingRafId !== null) {
    cancelAnimationFrame(trackingRafId);
    trackingRafId = null;
  }
}

cameraFlipBtn.addEventListener("click", async () => {
  const next = facingMode === "environment" ? "user" : "environment";
  cameraFlipBtn.disabled = true;
  try {
    await startCamera(next);
    calibrationOffset = { yaw: 0, pitch: 0, roll: 0 };
    resetPoseFilters();
  } catch (err) {
    console.warn("[Palm] Camera flip failed:", err);
  } finally {
    cameraFlipBtn.disabled = false;
  }
});

// ── Emotion heuristic ──────────────────────────────────────────────────────

function inferEmotion(text) {
  const t = text.toLowerCase();
  if (/すごい|最高|やった|わあ|わーい|amazing|awesome|woohoo|!{2,}|！{2,}/.test(t)) {
    return { emotion: "excitement", intensity: "high" };
  }
  if (/ありがとう|感謝|助かる|thank/.test(t)) {
    return { emotion: "gratitude", intensity: "neutral" };
  }
  if (/大丈夫|無理しないで|つらい|大変|心配|応援|ゆっくり|そばにいる|休んで|care|okay|worry/.test(t)) {
    return { emotion: "caring", intensity: "neutral" };
  }
  if (/びっくり|えっ|まじ|本当|驚|wow|really\?!/.test(t)) {
    return { emotion: "surprise", intensity: "neutral" };
  }
  if (/ごめん|残念|悲しい|寂しい|sorry|sad/.test(t)) {
    return { emotion: "disappointment", intensity: "low" };
  }
  if (/なるほど|わかった|そういうこと|気づい|aha|i see/.test(t)) {
    return { emotion: "realization", intensity: "neutral" };
  }
  if (/[?？]|かな|どう|なに|何|教えて|tell me|what|how|why/.test(t)) {
    return { emotion: "curiosity", intensity: "neutral" };
  }
  if (/うれしい|嬉しい|楽しい|いいね|素敵|happy|glad|great|nice/.test(t)) {
    return { emotion: "joy", intensity: "neutral" };
  }
  return { emotion: "caring", intensity: "low" };
}

// ── Presenter events (registered BEFORE initializeWithConnectKey) ──────────

function attachPresenterListeners(el) {
  el.addEventListener(
    "PRESENTER_STATUS",
    (/** @type {CustomEvent<PresenterStatusEvent>} */ e) => {
      if (el !== presenter) return;
      const { status, message } = e.detail ?? {};
      if (status === "Failed") {
        presenterReady = false;
        isLaunching = false;
        startOverlay.hidden = false;
        startBtn.disabled = false;
        startBtn.textContent = isJaUi ? "もう一度試す" : "Try Again";
        startHint.textContent = message
          ? `${isJaUi ? "エラー" : "Error"}: ${message}`
          : isJaUi
            ? "起動に失敗しました。もう一度タップしてください。"
            : "Failed to start. Tap again to retry.";
        return;
      }
      if (status === "Ready") {
        presenterReady = true;
        isLaunching = false;
        startOverlay.hidden = true;
        topLeftActions.hidden = false;
        topActions.hidden = false;
        startNewHistorySession();
        maybeShowTutorial();
        chatHud.hidden = false;
        presenter.updateCameraAngle?.("fullbody");
        applyDefault3DOrbit();
        syncControls();

        if (cameraStream && handLandmarker) {
          setArTrackingMode(true);
        }

        // Start live hands-free call-style mic automatically (no auto-speech greeting)
        if (micStream && appConfig?.stt) {
          liveVoiceEnabled = true;
          micBtn.hidden = false;
          startVadLoop();
          syncControls();
        }
      }
    },
  );

  el.addEventListener("ALL_PERFORMANCE_FINISHED", () => {
    if (el !== presenter) return;
    setSpeaking(false);
  });

  el.addEventListener("CONNECT_KEY_REJECTED", () => {
    if (el !== presenter) return;
    startOverlay.hidden = false;
    startBtn.disabled = false;
    startBtn.textContent = UI.readyBtn;
    startHint.textContent = isJaUi
      ? "APIキーが拒否されました。設定を確認してください。"
      : "API key was rejected. Please check the configuration.";
  });
}

attachPresenterListeners(presenter);

// ── End session (stop camera, mic, speech & presenter) ─────────────────────

function endSession() {
  liveVoiceEnabled = false;
  stopMicSession();

  stopTrackingLoop();
  stopCamera();
  arTrackingEnabled = false;
  palmVisible = false;
  avatarLayer.classList.remove("is-ar");
  avatarLayer.classList.add("is-fixed");
  avatarRig.classList.remove("is-visible");
  avatarRig.style.transform = "";
  palmGuide.hidden = true;

  try {
    presenter.interruptPresentation?.();
    presenter.disconnect?.();
    presenter.dispose?.();
  } catch (err) {
    console.debug("[Palm] Presenter cleanup:", err);
  }

  const fresh = /** @type {typeof presenter} */ (
    document.createElement("sv-presenter")
  );
  fresh.id = "presenter";
  presenter.replaceWith(fresh);
  presenter = fresh;
  attachPresenterListeners(presenter);

  presenterReady = false;
  isLaunching = false;
  isSpeaking = false;
  isAwaitingReply = false;

  topLeftActions.hidden = true;
  topActions.hidden = true;
  closeHistoryDrawer();
  setPlacementMode("palm", true);
  chatHud.hidden = true;
  cameraFlipBtn.hidden = true;

  startOverlay.hidden = false;
  startBtn.disabled = false;
  startBtn.textContent = isJaUi ? "もう一度開始" : "Start Again";
  startHint.textContent = isJaUi ? "セッションを停止しました" : "Session stopped";
}

endSessionBtn.addEventListener("click", endSession);

// ── iOS AudioSession helper (forces loud speaker output instead of earpiece)

function setAudioSessionType(type) {
  try {
    if ("audioSession" in navigator && navigator.audioSession) {
      navigator.audioSession.type = type;
    }
  } catch {
    // Not supported on this browser
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Speak / Interrupt ──────────────────────────────────────────────────────

async function fetchElevenLabsAudio(text) {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
  return res.arrayBuffer();
}

async function speak(text, tone = inferEmotion(text)) {
  const trimmed = text.trim();
  if (!presenterReady || !trimmed) return false;
  presenter.setThinking?.(false);
  if (document.hidden) return false;

  // Cancel any in-flight recording while avatar speaks; keep call-style mic stream open
  abortCurrentRecording();
  await presenter.resumeAudioPlayback?.();

  setSpeaking(true);

  try {
    if (appConfig?.tts && typeof presenter.presentWithAudio === "function") {
      try {
        const audioBuf = await fetchElevenLabsAudio(trimmed);
        const result = await presenter.presentWithAudio(audioBuf, trimmed, tone);
        if (result?.success) {
          armSpeakFailsafe(trimmed);
          return true;
        }
      } catch (ttsErr) {
        console.warn("[Palm] ElevenLabs fallback to present():", ttsErr);
      }
    }

    const result = await presenter.present(trimmed, tone);
    if (!result?.success) {
      appendMessage(
        "error",
        `${isJaUi ? "音声再生に失敗しました" : "Audio playback failed"} (${result?.code ?? "unknown"})`,
      );
      return false;
    }
    armSpeakFailsafe(trimmed);
    return true;
  } catch (err) {
    console.error("[Palm] speak() threw:", err);
    return false;
  }
}

function interruptSpeaking() {
  presenter.interruptPresentation?.();
  setSpeaking(false);
}

stopBtn.addEventListener("click", interruptSpeaking);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    abortCurrentRecording();
    if (isSpeaking) interruptSpeaking();
  }
});

// ── Chat submission ────────────────────────────────────────────────────────

const toConnectMessages = (turns) =>
  turns.map(({ role, text }) => ({ role, parts: [{ type: "text", text }] }));

async function sendMessage(rawText) {
  const text = rawText.trim();
  if (!text || isAwaitingReply || isSpeaking || !canChat()) return;

  // Follow the language the user actually used, so the next utterance is
  // recognized in that language (the JA/EN button remains a manual override).
  const detected = detectLang(text);
  if (detected && detected !== speechLang) setSpeechLang(detected);

  abortCurrentRecording();

  chatInput.value = "";
  appendMessage("user", text);
  chatHistory.push({ role: "user", text });

  setAwaitingReply(true);
  presenter.setListening?.(false);
  presenter.setThinking?.(true);

  let queued = false;
  try {
    const windowed = chatHistory.slice(-MAX_HISTORY_TURNS);
    const res = await request("/api/palm/chat", {
      messages: toConnectMessages(windowed),
    });

    if (res.status !== "succeeded" || !res.reply_text) {
      throw new Error(`chatbot status: ${res.status ?? "unknown"}`);
    }

    const reply = res.reply_text.trim();
    appendMessage("assistant", reply);
    chatHistory.push({ role: "assistant", text: reply });
    queued = await speak(reply);
  } catch (err) {
    if (chatHistory.at(-1)?.role === "user") chatHistory.pop();
    presenter.setThinking?.(false);
    const code = err.data?.code;
    const isSubIssue =
      code === CREDIT_EXHAUSTED_CODE || code === NO_SUBSCRIPTION_CODE;
    appendMessage(
      "error",
      isSubIssue
        ? isJaUi
          ? "クレジットの上限に達しました。"
          : "Usage limit reached."
        : `${isJaUi ? "返答の取得に失敗しました" : "Failed to get a reply"}: ${err.message}`,
    );
  } finally {
    setAwaitingReply(false);
    if (!queued) setSpeaking(false);
  }
}

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendMessage(chatInput.value);
});

// ── Call-style always-on microphone + VAD + Server STT (/api/stt) ─────────
// Keeps one getUserMedia audio stream open for the entire session (like Google
// Meet / Zoom), avoiding iOS Safari's Web Speech API second-turn freeze.

const VAD_START_RMS = 0.022;
const VAD_STOP_RMS = 0.014;
const VAD_SILENCE_MS = 1000;
const VAD_MIN_SPEECH_MS = 350;
const VAD_MAX_RECORD_MS = 12000;

let micStream = null;
let vadAudioCtx = null;
let vadAnalyser = null;
let vadBuffer = null;
let vadTimer = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordStartedAt = 0;
let lastSpeechAt = 0;
let discardNextRecording = false;
let isTranscribing = false;
let micCooldownUntil = 0;

function pickRecorderMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/webm",
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? "";
}

async function startMicSession() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error(
      isJaUi
        ? "このブラウザは音声録音に対応していません"
        : "This browser doesn't support audio recording",
    );
  }
  stopMicSession();

  setAudioSessionType("play-and-record");
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  vadAudioCtx = new AudioCtx();
  if (vadAudioCtx.state === "suspended") {
    await vadAudioCtx.resume().catch(() => {});
  }
  const source = vadAudioCtx.createMediaStreamSource(micStream);
  vadAnalyser = vadAudioCtx.createAnalyser();
  vadAnalyser.fftSize = 1024;
  source.connect(vadAnalyser);
  vadBuffer = new Float32Array(vadAnalyser.fftSize);
  micBtn.hidden = false;
}

function stopMicSession() {
  stopVadLoop();
  abortCurrentRecording();
  if (vadAudioCtx) {
    vadAudioCtx.close().catch(() => {});
    vadAudioCtx = null;
  }
  vadAnalyser = null;
  vadBuffer = null;
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  isListening = false;
  isTranscribing = false;
  setAudioSessionType("auto");
  syncControls();
}

function startVadLoop() {
  if (vadTimer || !vadAnalyser || !vadBuffer) return;
  vadTimer = setInterval(() => {
    if (
      !liveVoiceEnabled ||
      !presenterReady ||
      !micStream ||
      !vadAnalyser ||
      document.hidden ||
      isSpeaking ||
      isAwaitingReply ||
      isTranscribing
    ) {
      return;
    }

    const now = Date.now();
    if (now < micCooldownUntil) return;

    vadAnalyser.getFloatTimeDomainData(vadBuffer);
    let sumSq = 0;
    for (let i = 0; i < vadBuffer.length; i++) {
      sumSq += vadBuffer[i] * vadBuffer[i];
    }
    const rms = Math.sqrt(sumSq / vadBuffer.length);

    if (!isListening) {
      if (rms >= VAD_START_RMS) {
        beginRecording(now);
      }
    } else {
      updateVoiceBars(rms);
      if (rms >= VAD_STOP_RMS) {
        lastSpeechAt = now;
      }
      const silenceElapsed = now - lastSpeechAt;
      const recordElapsed = now - recordStartedAt;
      if (silenceElapsed >= VAD_SILENCE_MS || recordElapsed >= VAD_MAX_RECORD_MS) {
        finishRecording();
      }
    }
  }, 50);
}

function stopVadLoop() {
  if (vadTimer) {
    clearInterval(vadTimer);
    vadTimer = null;
  }
}

function beginRecording(now) {
  if (!micStream || isListening) return;
  const mimeType = pickRecorderMimeType();
  try {
    mediaRecorder = mimeType
      ? new MediaRecorder(micStream, { mimeType })
      : new MediaRecorder(micStream);
  } catch (err) {
    console.warn("[Palm] MediaRecorder init failed:", err);
    return;
  }

  recordedChunks = [];
  discardNextRecording = false;
  recordStartedAt = now;
  lastSpeechAt = now;
  isListening = true;
  presenter.setListening?.(true);
  syncControls();

  mediaRecorder.addEventListener("dataavailable", (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  });

  mediaRecorder.addEventListener("stop", async () => {
    const durationMs = Date.now() - recordStartedAt;
    const shouldDiscard = discardNextRecording;
    const chunks = recordedChunks;
    const usedMime = mediaRecorder?.mimeType || mimeType || "audio/webm";
    mediaRecorder = null;
    recordedChunks = [];
    isListening = false;
    presenter.setListening?.(false);
    syncControls();

    if (shouldDiscard || durationMs < VAD_MIN_SPEECH_MS || chunks.length === 0) {
      return;
    }

    const blob = new Blob(chunks, { type: usedMime });
    if (blob.size < 1000) return;

    await transcribeAndSend(blob, usedMime);
  });

  try {
    mediaRecorder.start();
  } catch (err) {
    console.warn("[Palm] mediaRecorder.start failed:", err);
    mediaRecorder = null;
    isListening = false;
    presenter.setListening?.(false);
    syncControls();
  }
}

function finishRecording() {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    try {
      mediaRecorder.stop();
    } catch {}
  }
}

function abortCurrentRecording() {
  if (mediaRecorder && mediaRecorder.state === "recording") {
    discardNextRecording = true;
    try {
      mediaRecorder.stop();
    } catch {}
  }
  isListening = false;
  presenter.setListening?.(false);
  syncControls();
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = /** @type {string} */ (reader.result);
      resolve(res.split(",")[1] ?? "");
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function transcribeAndSend(blob, mimeType) {
  if (isTranscribing || isAwaitingReply || isSpeaking) return;
  isTranscribing = true;
  syncControls();

  try {
    const audioBase64 = await blobToBase64(blob);
    const { text } = await request("/api/stt", { audioBase64, mimeType });
    const cleaned = (text ?? "").trim();
    // Ignore tiny punctuation-only or noise-tag artifacts from STT
    if (!cleaned || /^[\s.,。、!?！？()（）\[\]【】]+$/.test(cleaned)) {
      return;
    }
    await sendMessage(cleaned);
  } catch (err) {
    console.warn("[Palm] Server STT failed:", err);
    showToast(isJaUi ? "音声認識に失敗しました" : "Speech recognition failed", 2000);
  } finally {
    isTranscribing = false;
    syncControls();
  }
}

micBtn.addEventListener("click", async () => {
  // If currently recording speech, tapping mic finishes and sends immediately
  if (isListening) {
    finishRecording();
    return;
  }

  liveVoiceEnabled = !liveVoiceEnabled;
  if (liveVoiceEnabled) {
    if (!micStream) {
      try {
        await startMicSession();
      } catch (err) {
        liveVoiceEnabled = false;
        showToast(isJaUi ? "マイクを許可してください" : "Please allow microphone access", 2200);
        syncControls();
        return;
      }
    }
    if (vadAudioCtx?.state === "suspended") {
      await vadAudioCtx.resume().catch(() => {});
    }
    startVadLoop();
    showToast(isJaUi ? "ライブ会話 ON" : "Live chat ON");
  } else {
    abortCurrentRecording();
    showToast(isJaUi ? "ライブ会話 OFF" : "Live chat OFF");
  }
  syncControls();
});

// ── Language (auto-detect spoken language) ─────────────────────────────────

function detectLang(text) {
  if (/[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/.test(text)) return "ja-JP";
  if (/[A-Za-z]/.test(text)) return "en-US";
  return null;
}

function setSpeechLang(lang) {
  speechLang = lang;
}

// ── Target resolution ──────────────────────────────────────────────────────

async function resolvePalmTarget(cfg) {
  const base = cfg.fixedTarget ?? {};
  try {
    const [scenesRes, voicesRes] = await Promise.all([
      request("/api/scenes"),
      request("/api/voices"),
    ]);
    const scenes = scenesRes.items ?? [];
    const voices = voicesRes.items ?? [];

    const transparentScene = scenes.find(
      (s) => Array.isArray(s.tags) && s.tags.includes("background:transparent"),
    );

    const preferredVoice =
      voices.find(
        (v) => /female.*cute and kind/i.test(v.name) && v.languages?.includes("ja"),
      ) ||
      voices.find((v) => /female.*japanese/i.test(v.name)) ||
      voices.find((v) => v.languages?.includes("ja"));

    return {
      avatarId: base.avatarId,
      sceneId: transparentScene?.id ?? base.sceneId,
      voiceId: preferredVoice?.id ?? base.voiceId,
      personalityTrait: "Casual",
    };
  } catch {
    return {
      ...base,
      personalityTrait: "Casual",
    };
  }
}

// ── Start button handler ───────────────────────────────────────────────────

startBtn.addEventListener("click", async () => {
  if (
    isLaunching ||
    !presenterEngineReady ||
    !selectedTarget?.avatarId ||
    !selectedTarget?.sceneId
  ) {
    return;
  }
  isLaunching = true;
  startBtn.disabled = true;
  startBtn.textContent = isJaUi ? "起動中…" : "Starting…";

  // Request motion permission synchronously within the tap (iOS requirement)
  const orientationPromise = requestOrientationAccess();

  try {
    await presenter.resumeAudioPlayback?.();
    await orientationPromise;

    const [keyRes] = await Promise.all([
      request("/api/connect-key"),
      startCamera("environment").catch((err) => {
        console.warn("[Palm] Camera unavailable, using fixed mode:", err);
      }),
      initHandLandmarker().catch((err) => {
        console.warn("[Palm] Hand Landmarker unavailable, using fixed mode:", err);
      }),
      appConfig?.stt
        ? startMicSession().catch((err) => {
            console.warn("[Palm] Mic unavailable, text-only mode:", err);
          })
        : Promise.resolve(),
    ]);

    await presenter.initializeWithConnectKey(keyRes.connect_key, selectedTarget);
  } catch (err) {
    console.error("[Palm] Launch failed:", err);
    isLaunching = false;
    startBtn.disabled = false;
    startBtn.textContent = isJaUi ? "もう一度試す" : "Try Again";
    startHint.textContent = `${isJaUi ? "起動エラー" : "Launch error"}: ${err.message}`;
  }
});

// ── Bootstrap ──────────────────────────────────────────────────────────────

async function bootstrap() {
  try {
    appConfig = await request("/api/config");
    if (appConfig.mock) {
      throw new Error(
        isJaUi
          ? "モックモードではアバターを起動できません"
          : "Avatar can't launch in mock mode",
      );
    }

    const [target] = await Promise.all([
      resolvePalmTarget(appConfig),
      loadPresenterEngine(appConfig.presenterUrl).then(() => {
        presenterEngineReady = true;
      }),
    ]);

    selectedTarget = target;
    if (!selectedTarget?.avatarId || !selectedTarget?.sceneId) {
      throw new Error(
        isJaUi
          ? "アバターまたは透明シーンの取得に失敗しました"
          : "Failed to load avatar or transparent scene",
      );
    }

    startBtn.disabled = false;
    startBtn.textContent = UI.readyBtn;
  } catch (err) {
    console.error("[Palm] Bootstrap failed:", err);
    startBtn.disabled = true;
    startBtn.textContent = isJaUi ? "起動できません" : "Unavailable";
    startHint.textContent = err.message;
  }
}

// ── Surface Placement Mode (iOS & Android 3D Gyro Spatial Anchor) ──────────

let placementMode = "palm"; // "palm" | "surface"
let surfacePos = { x: 0.5, y: 0.64 };
let surfaceUserScale = 1.0;
let surfaceAnchorDir = null; // 3D unit vector in world space
let isHoldingAvatar = false;
let holdTimer = null;
let holdPointerId = null;
const activePointers = new Map();
let pinchStartDist = 0;
let pinchStartScale = 1.0;

const DEG2RAD = Math.PI / 180;

// Build 3x3 rotation matrix (device -> world) from DeviceOrientation Z-X'-Y'' (alpha, beta, gamma)
function getDeviceToWorldMatrix(alphaDeg, betaDeg, gammaDeg) {
  const a = alphaDeg * DEG2RAD;
  const b = betaDeg * DEG2RAD;
  const g = gammaDeg * DEG2RAD;
  const cZ = Math.cos(a), sZ = Math.sin(a);
  const cX = Math.cos(b), sX = Math.sin(b);
  const cY = Math.cos(g), sY = Math.sin(g);

  return [
    cZ * cY - sZ * sX * sY, -cX * sZ, cY * sZ * sX + cZ * sY,
    cY * sZ + cZ * sX * sY,  cZ * cX, sZ * sY - cZ * cY * sX,
    -cX * sY,                sX,      cX * cY,
  ];
}

function mulMat3Vec3(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function mulMat3TransposeVec3(m, v) {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

function getCameraFovTan(rect) {
  // Portrait rear camera vertical FOV ~62 deg
  const tanHalfY = Math.tan((62 * DEG2RAD) / 2);
  const tanHalfX = tanHalfY * (rect.width / Math.max(1, rect.height));
  return { tanHalfX, tanHalfY };
}

function captureSurfaceGyroAnchor() {
  if (deviceAlphaDeg === null || deviceBetaDeg === null) {
    surfaceAnchorDir = null;
    return;
  }
  const rect = stage.getBoundingClientRect();
  const { tanHalfX, tanHalfY } = getCameraFovTan(rect);
  // Screen normalized (-1..1) -> camera ray (device frame: +X right, +Y up, -Z forward)
  const ndcX = (surfacePos.x - 0.5) * 2;
  const ndcY = (0.5 - surfacePos.y) * 2;
  const rayCam = [ndcX * tanHalfX, ndcY * tanHalfY, -1];
  const len = Math.hypot(rayCam[0], rayCam[1], rayCam[2]);
  const unitCam = [rayCam[0] / len, rayCam[1] / len, rayCam[2] / len];
  const R = getDeviceToWorldMatrix(deviceAlphaDeg, deviceBetaDeg, deviceRollDeg || 0);
  surfaceAnchorDir = mulMat3Vec3(R, unitCam);
}

function computeDepthScale() {
  // Higher on screen = farther away (smaller); lower = closer (larger)
  const t = clamp((surfacePos.y - 0.22) / (0.86 - 0.22), 0, 1);
  const perspective = 0.52 + t * 0.78;
  return clamp(perspective * surfaceUserScale, 0.35, 1.85);
}

function renderSurfaceAvatar() {
  const rect = stage.getBoundingClientRect();
  let x = rect.width * surfacePos.x;
  let y = rect.height * surfacePos.y;
  let behindCamera = false;

  if (
    surfaceAnchorDir !== null &&
    deviceAlphaDeg !== null &&
    deviceBetaDeg !== null
  ) {
    const R = getDeviceToWorldMatrix(deviceAlphaDeg, deviceBetaDeg, deviceRollDeg || 0);
    const local = mulMat3TransposeVec3(R, surfaceAnchorDir);
    if (local[2] >= -0.08) {
      behindCamera = true;
    } else {
      const { tanHalfX, tanHalfY } = getCameraFovTan(rect);
      const ndcX = local[0] / (-local[2] * tanHalfX);
      const ndcY = local[1] / (-local[2] * tanHalfY);
      x = (0.5 + ndcX * 0.5) * rect.width;
      y = (0.5 - ndcY * 0.5) * rect.height;
    }
  }

  const scale = computeDepthScale();
  const tx = x - RIG_ANCHOR_X;
  const ty = y - RIG_ANCHOR_Y;
  avatarRig.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
  palmShadow.style.transform = `translateX(-50%) scale(${(scale * 1.05).toFixed(3)}, ${(scale * 0.85).toFixed(3)})`;
  avatarRig.classList.toggle("is-visible", !behindCamera);
  palmGuide.hidden = true;
}

function setPlacementMode(mode, silent = false) {
  placementMode = mode;
  const isSurface = mode === "surface";
  placeBtn.classList.toggle("is-active", isSurface);
  placeIcon.textContent = isSurface ? "back_hand" : "push_pin";
  stage.style.touchAction = isSurface ? "none" : "";

  if (isSurface) {
    surfacePos = { x: 0.5, y: 0.64 };
    surfaceUserScale = 1.0;
    captureSurfaceGyroAnchor();
    avatarLayer.classList.add("is-ar");
    avatarLayer.classList.remove("is-fixed");
    applyDefault3DOrbit();
    renderSurfaceAvatar();
    if (!silent) {
      showToast(
        isJaUi
          ? "空間固定モード：アバターを長押しで移動（上下で奥行き変化）"
          : "Spatial anchor mode: hold avatar to move (up/down adjusts depth)",
      );
    }
  } else if (arTrackingEnabled) {
    surfaceAnchorDir = null;
    palmVisible = false;
    avatarRig.classList.remove("is-visible", "is-holding");
    palmGuide.hidden = false;
    resetPoseFilters();
    if (!silent) {
      showToast(isJaUi ? "手のひら追従モードに戻しました" : "Back to palm mode");
    }
  }
}

placeBtn.addEventListener("click", () => {
  const motionPromise = requestOrientationAccess();
  const nextMode = placementMode === "palm" ? "surface" : "palm";
  setPlacementMode(nextMode);
  if (nextMode === "surface") {
    motionPromise.then((ok) => {
      if (!ok && placementMode === "surface") {
        showToast(
          isJaUi
            ? "モーションセンサーが使えません。ドラッグで位置を調整してください"
            : "Motion sensor unavailable. Drag to position the avatar.",
          3000,
        );
      }
    });
  }
});

function updateSurfaceFromPointer(ev) {
  if (placementMode !== "surface") return;
  const rect = stage.getBoundingClientRect();
  surfacePos.x = clamp((ev.clientX - rect.left) / rect.width, 0.12, 0.88);
  surfacePos.y = clamp((ev.clientY - rect.top) / rect.height, 0.22, 0.86);
  captureSurfaceGyroAnchor();
  renderSurfaceAvatar();
}

function isNearAvatar(ev) {
  const rect = stage.getBoundingClientRect();
  const ax = rect.left + rect.width * surfacePos.x;
  const ay = rect.top + rect.height * surfacePos.y;
  const dx = ev.clientX - ax;
  const dy = ev.clientY - (ay - 90); // avatar stands above anchor
  return Math.hypot(dx, dy) < 150;
}

stage.addEventListener("pointerdown", (ev) => {
  if (placementMode !== "surface") return;
  if (ev.target.closest("button, input, form, .history-drawer, .tutorial-overlay")) return;
  activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

  if (activePointers.size === 2) {
    // Two-finger pinch for fine depth/size adjustment
    clearTimeout(holdTimer);
    isHoldingAvatar = false;
    avatarRig.classList.remove("is-holding");
    const pts = Array.from(activePointers.values());
    pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    pinchStartScale = surfaceUserScale;
    return;
  }

  if (isNearAvatar(ev)) {
    holdPointerId = ev.pointerId;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      isHoldingAvatar = true;
      avatarRig.classList.add("is-holding");
    }, 160);
  }
});

stage.addEventListener("pointermove", (ev) => {
  if (placementMode !== "surface") return;
  if (activePointers.has(ev.pointerId)) {
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  }
  if (activePointers.size === 2 && pinchStartDist > 0) {
    const pts = Array.from(activePointers.values());
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    surfaceUserScale = clamp(pinchStartScale * (dist / pinchStartDist), 0.5, 2.0);
    renderSurfaceAvatar();
    return;
  }
  if (isHoldingAvatar && ev.pointerId === holdPointerId) {
    updateSurfaceFromPointer(ev);
  }
});

function releasePointer(ev) {
  activePointers.delete(ev.pointerId);
  if (ev.pointerId === holdPointerId) {
    clearTimeout(holdTimer);
    isHoldingAvatar = false;
    holdPointerId = null;
    avatarRig.classList.remove("is-holding");
  }
  if (activePointers.size < 2) {
    pinchStartDist = 0;
  }
}

window.addEventListener("pointerup", releasePointer);
window.addEventListener("pointercancel", releasePointer);

window.addEventListener("resize", () => {
  if (placementMode === "surface") renderSurfaceAvatar();
});

// ── New Chat Session (+) Button ────────────────────────────────────────────

newChatBtn.addEventListener("click", () => {
  chatLog.innerHTML = "";
  startNewHistorySession();
  showToast(isJaUi ? "新しい会話を開始しました" : "Started a new chat");
});

// ── First-visit Tutorial ───────────────────────────────────────────────────

const TUTORIAL_KEY = "palm_tutorial_seen_v1";

function maybeShowTutorial() {
  try {
    if (localStorage.getItem(TUTORIAL_KEY)) return;
  } catch {
    return;
  }
  tutorialTitle.textContent = isJaUi ? "かんたん操作ガイド" : "Quick Guide";
  tutorialCloseBtn.textContent = isJaUi ? "はじめる" : "Got it";
  const items = isJaUi
    ? [
        ["back_hand", "手のひらをカメラに向けるとアバターが現れ、手を握ると消えます。"],
        ["push_pin", "右上のピンで机の上などに固定。アバターを長押しドラッグで位置・奥行きを調整できます。"],
        ["mic", "そのまま話しかけるだけ！日本語・英語を自動で認識します。"],
        ["menu", "左上のメニューから過去の会話履歴をいつでも見返せます。"],
      ]
    : [
        ["back_hand", "Hold up your palm to summon your companion; close your hand to hide it."],
        ["push_pin", "Tap the pin icon to place on a desk. Hold & drag the avatar to move and adjust depth."],
        ["mic", "Just speak naturally — your spoken language is detected automatically."],
        ["menu", "Open the top-left menu anytime to review past chat transcripts."],
      ];
  tutorialSteps.innerHTML = "";
  for (const [icon, text] of items) {
    const li = document.createElement("li");
    const sp = document.createElement("span");
    sp.className = "material-symbols-rounded";
    sp.textContent = icon;
    const tx = document.createElement("span");
    tx.textContent = text;
    li.append(sp, tx);
    tutorialSteps.append(li);
  }
  tutorialOverlay.hidden = false;
}

tutorialCloseBtn.addEventListener("click", () => {
  tutorialOverlay.hidden = true;
  try {
    localStorage.setItem(TUTORIAL_KEY, "1");
  } catch {
    // ignore
  }
});

// ── ChatGPT-style Conversation History Drawer ──────────────────────────────

const HISTORY_KEY = "palm_companion_sessions_v1";
let currentSessionId = null;

function loadHistorySessions() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistorySessions(sessions) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(sessions.slice(0, 50)));
  } catch {
    // ignore storage quota errors
  }
}

function startNewHistorySession() {
  currentSessionId = `s_${Date.now()}`;
}

function recordSessionMessage(role, text) {
  if (!text) return;
  if (!currentSessionId) startNewHistorySession();
  const sessions = loadHistorySessions();
  let session = sessions.find((s) => s.id === currentSessionId);
  const now = Date.now();
  if (!session) {
    session = {
      id: currentSessionId,
      title: text.slice(0, 36),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    sessions.unshift(session);
  }
  if (role === "user" && session.messages.every((m) => m.role !== "user")) {
    session.title = text.slice(0, 36);
  }
  session.updatedAt = now;
  session.messages.push({ role, text, ts: now });
  saveHistorySessions(sessions);
}

function formatShortTime(ts) {
  try {
    return new Date(ts).toLocaleString(isJaUi ? "ja-JP" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function showDrawerListView() {
  drawerBackBtn.hidden = true;
  drawerTitle.textContent = isJaUi ? "会話履歴" : "Chat History";
  drawerDetailView.hidden = true;
  drawerListView.hidden = false;

  const sessions = loadHistorySessions();
  sessionListEl.innerHTML = "";
  drawerEmptyEl.textContent = isJaUi
    ? "まだ会話履歴がありません"
    : "No conversations yet";
  drawerEmptyEl.hidden = sessions.length > 0;

  for (const s of sessions) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "session-item";

    const title = document.createElement("span");
    title.className = "session-item-title";
    title.textContent = s.title || (isJaUi ? "無題の会話" : "Untitled chat");

    const meta = document.createElement("span");
    meta.className = "session-item-meta";
    const countLabel = isJaUi
      ? `${s.messages.length}件のメッセージ`
      : `${s.messages.length} messages`;
    meta.textContent = `${formatShortTime(s.updatedAt || s.createdAt)} · ${countLabel}`;

    btn.append(title, meta);
    btn.addEventListener("click", () => showDrawerDetailView(s));
    li.append(btn);
    sessionListEl.append(li);
  }
}

function showDrawerDetailView(session) {
  drawerBackBtn.hidden = false;
  drawerTitle.textContent = session.title || (isJaUi ? "会話全文" : "Transcript");
  drawerListView.hidden = true;
  drawerDetailView.hidden = false;

  detailMessagesEl.innerHTML = "";
  for (const m of session.messages) {
    const li = document.createElement("li");
    li.className = `detail-msg ${m.role === "user" ? "user" : "assistant"}`;
    li.textContent = m.text;
    if (m.ts) {
      const time = document.createElement("span");
      time.className = "detail-msg-time";
      time.textContent = formatShortTime(m.ts);
      li.append(time);
    }
    detailMessagesEl.append(li);
  }
  drawerDetailView.scrollTop = drawerDetailView.scrollHeight;
}

function openHistoryDrawer() {
  showDrawerListView();
  drawerBackdrop.hidden = false;
  historyDrawer.hidden = false;
}

function closeHistoryDrawer() {
  drawerBackdrop.hidden = true;
  historyDrawer.hidden = true;
}

menuBtn.addEventListener("click", openHistoryDrawer);
drawerCloseBtn.addEventListener("click", closeHistoryDrawer);
drawerBackdrop.addEventListener("click", closeHistoryDrawer);
drawerBackBtn.addEventListener("click", showDrawerListView);

await bootstrap();
