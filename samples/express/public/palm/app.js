/**
 * Palm Companion — AR手のひらアシスタント (Stage A + B)
 *
 * - Perxona Connect Kit (`<sv-presenter>` with built-in catalog avatar & transparent scene)
 * - Rear camera (`getUserMedia`) fullscreen background (processed strictly in-browser)
 * - MediaPipe Hand Landmarker (`@mediapipe/tasks-vision`) for real-time palm tracking
 * - One Euro Filter smoothing + fade in/out when hand opens / closes or leaves frame
 * - Instant toggle between AR palm-tracking mode and fixed overlay fallback
 */

/** @typedef {import('@perxona/presenter-types').PresenterStatusEvent} PresenterStatusEvent */
/** @typedef {import('@perxona/presenter-types').PerformanceStateEvent} PerformanceStateEvent */

// ── DOM refs ───────────────────────────────────────────────────────────────

/** @type {HTMLElement & import('@perxona/presenter-types').IPresentationWidget} */
const presenter = document.getElementById("presenter");
const stage = document.getElementById("stage");
const cameraVideo = /** @type {HTMLVideoElement} */ (
  document.getElementById("camera-video")
);
const avatarLayer = document.getElementById("avatar-layer");
const avatarRig = document.getElementById("avatar-rig");
const palmGuide = document.getElementById("palm-guide");

const startOverlay = document.getElementById("start-overlay");
const startBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("start-btn")
);
const startHint = document.getElementById("start-hint");
const prereqNotice = document.getElementById("prereq-notice");

const statusDot = document.getElementById("status-dot");
const statusBadge = document.getElementById("status-badge");
const emotionBadge = document.getElementById("emotion-badge");
const arModeBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("ar-mode-btn")
);
const cameraFlipBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("camera-flip-btn")
);

const chatHud = document.getElementById("chat-hud");
const chatLog = document.getElementById("chat-log");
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
const RIG_ANCHOR_Y = RIG_HEIGHT * 0.85;
const PALM_LOST_GRACE_MS = 220;

const CREDIT_EXHAUSTED_CODE = 1003;
const NO_SUBSCRIPTION_CODE = 14005;
const MAX_HISTORY_TURNS = 20;

const GREETING =
  "やっほー！手のひらの上でいつでも話聞くよ。今日はどんな感じ？";

const OWN_LLM_SYSTEM_PROMPT =
  "あなたは手のひらサイズの小さなAIコンパニオンです。" +
  "ユーザーにとって気軽に話しかけられる、やさしく親しみやすい相棒として振る舞ってください。" +
  "返答は音声で読み上げられるため、1〜2文の短い自然な話し言葉で答え、マークダウン記号は一切使わないでください。";

// ── App state ──────────────────────────────────────────────────────────────

let appConfig = null;
let selectedTarget = null;
let activeChatbotId = null;
let presenterEngineReady = false;
let presenterReady = false;
let isLaunching = false;
let isAwaitingReply = false;
let isSpeaking = false;
let isListening = false;

// Camera & AR tracking state
let cameraStream = null;
let facingMode = "environment";
let handLandmarker = null;
let arTrackingEnabled = false;
let trackingRafId = null;
let frameCounter = 0;
let lastVideoTime = -1;
let lastPalmSeenAt = 0;
let palmVisible = false;

/** @type {{ role: "user" | "assistant", text: string }[]} */
const chatHistory = [];

// ── One Euro Filter (jitter reduction for palm pose) ───────────────────────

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
  sinA: new OneEuroFilter({ minCutoff: 1.5, beta: 0.03 }),
  cosA: new OneEuroFilter({ minCutoff: 1.5, beta: 0.03 }),
};

function resetPoseFilters() {
  Object.values(poseFilters).forEach((f) => f.reset());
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
    throw new Error("このブラウザはカメラに対応していません");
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
    // Fallback to any available camera (e.g. laptop webcam)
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
  } catch (gpuErr) {
    console.warn("[Palm] GPU delegate unavailable, falling back to CPU:", gpuErr);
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

/**
 * Map a normalized MediaPipe landmark [0..1] into screen pixel coordinates,
 * accounting for `object-fit: cover` cropping and front-camera mirroring.
 */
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

/**
 * Determine whether the hand is open (palm spread) rather than closed into a fist.
 * Comparing fingertip distance vs knuckle distance from the wrist works reliably
 * for both left/right hands and front/rear cameras.
 */
function isHandOpen(landmarks) {
  const wrist = landmarks[0];
  const pairs = [
    [8, 5],   // index
    [12, 9],  // middle
    [16, 13], // ring
    [20, 17], // pinky
  ];
  let extendedCount = 0;
  for (const [tipIdx, mcpIdx] of pairs) {
    const tip = landmarks[tipIdx];
    const mcp = landmarks[mcpIdx];
    const tipDist = Math.hypot(tip.x - wrist.x, tip.y - wrist.y);
    const mcpDist = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    if (tipDist > mcpDist * 1.18) extendedCount++;
  }
  return extendedCount >= 3;
}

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

  arModeBtn.hidden = !cameraStream || !handLandmarker;
  arModeBtn.textContent = arTrackingEnabled ? "AR追従: ON" : "AR追従: 固定";
  arModeBtn.classList.toggle("is-active", arTrackingEnabled);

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
  }
}

function startTrackingLoop() {
  if (trackingRafId !== null) return;
  frameCounter = 0;
  lastVideoTime = -1;

  const tick = (now) => {
    trackingRafId = requestAnimationFrame(tick);
    if (!arTrackingEnabled || !handLandmarker || cameraVideo.readyState < 2) {
      return;
    }

    // Run hand detection every 2nd frame (~30fps) to keep mobile smooth
    frameCounter++;
    if (frameCounter % 2 !== 0) return;

    const videoTime = cameraVideo.currentTime;
    if (videoTime === lastVideoTime) return;
    lastVideoTime = videoTime;

    const result = handLandmarker.detectForVideo(cameraVideo, now);
    const landmarks = result?.landmarks?.[0];

    if (landmarks && isHandOpen(landmarks)) {
      const vw = cameraVideo.videoWidth;
      const vh = cameraVideo.videoHeight;
      const rect = stage.getBoundingClientRect();
      const cw = rect.width;
      const ch = rect.height;
      const mirrored = facingMode === "user";

      const p0 = landmarkToScreen(landmarks[0], vw, vh, cw, ch, mirrored);
      const p5 = landmarkToScreen(landmarks[5], vw, vh, cw, ch, mirrored);
      const p9 = landmarkToScreen(landmarks[9], vw, vh, cw, ch, mirrored);
      const p17 = landmarkToScreen(landmarks[17], vw, vh, cw, ch, mirrored);

      // Anchor feet near center of palm (centroid of 0, 5, 17 shifted slightly toward 9)
      const cx = (p0.x + p5.x + p17.x) / 3;
      const cy = (p0.y + p5.y + p17.y) / 3;
      const rawFootX = cx + (p9.x - p0.x) * 0.08;
      const rawFootY = cy + (p9.y - p0.y) * 0.08;

      // Palm width (index MCP to pinky MCP, ~8cm real world) drives scale
      const palmWidthPx = Math.hypot(p5.x - p17.x, p5.y - p17.y);
      const rawScale = Math.min(Math.max((palmWidthPx * 2.4) / RIG_WIDTH, 0.35), 2.1);

      // Orientation: wrist (0) -> middle MCP (9), upright = 0 rad
      const rawAngle = Math.atan2(p9.y - p0.y, p9.x - p0.x) + Math.PI / 2;

      if (!palmVisible) resetPoseFilters();

      const x = poseFilters.x.filter(rawFootX, now);
      const y = poseFilters.y.filter(rawFootY, now);
      const scale = poseFilters.scale.filter(rawScale, now);
      const sinA = poseFilters.sinA.filter(Math.sin(rawAngle), now);
      const cosA = poseFilters.cosA.filter(Math.cos(rawAngle), now);
      const angle = Math.atan2(sinA, cosA);

      const tx = x - RIG_ANCHOR_X;
      const ty = y - RIG_ANCHOR_Y;
      avatarRig.style.transform =
        `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) ` +
        `rotate(${angle.toFixed(3)}rad) ` +
        `scale(${scale.toFixed(3)})`;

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

arModeBtn.addEventListener("click", () => {
  setArTrackingMode(!arTrackingEnabled);
});

cameraFlipBtn.addEventListener("click", async () => {
  const next = facingMode === "environment" ? "user" : "environment";
  cameraFlipBtn.disabled = true;
  try {
    await startCamera(next);
    resetPoseFilters();
  } catch (err) {
    console.warn("[Palm] Camera flip failed:", err);
  } finally {
    cameraFlipBtn.disabled = false;
  }
});

// ── UI helpers ─────────────────────────────────────────────────────────────

function setStatus(label, state = "idle") {
  statusBadge.textContent = label;
  statusDot.className = "brand-dot";
  if (state === "ready") statusDot.classList.add("is-ready");
  if (state === "busy") statusDot.classList.add("is-busy");
  if (state === "error") statusDot.classList.add("is-error");
}

function showEmotion({ emotion, intensity }) {
  emotionBadge.textContent = `${emotion} · ${intensity}`;
  emotionBadge.hidden = false;
}

function appendMessage(role, text) {
  const li = document.createElement("li");
  li.className = `msg msg--${role}`;
  li.textContent = text;
  chatLog.append(li);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function canChat() {
  return Boolean(activeChatbotId || appConfig?.chat);
}

function syncControls() {
  const busy = isAwaitingReply || isSpeaking;
  chatInput.disabled = busy || !canChat();
  sendBtn.disabled = busy || !canChat();
  micBtn.disabled = busy || !canChat();
  stopBtn.hidden = !isSpeaking;
}

function setSpeaking(speaking) {
  isSpeaking = speaking;
  if (speaking) {
    setStatus("お話し中", "busy");
  } else if (presenterReady) {
    setStatus("待機中", "ready");
  }
  syncControls();
}

function setAwaitingReply(awaiting) {
  isAwaitingReply = awaiting;
  if (awaiting) {
    setStatus("考え中…", "busy");
  } else if (!isSpeaking && presenterReady) {
    setStatus("待機中", "ready");
  }
  syncControls();
}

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

presenter.addEventListener(
  "PRESENTER_STATUS",
  (/** @type {CustomEvent<PresenterStatusEvent>} */ e) => {
    const { status, message } = e.detail ?? {};
    if (status === "Initializing") {
      setStatus("アバター起動中…", "busy");
      return;
    }
    if (status === "Failed") {
      presenterReady = false;
      isLaunching = false;
      setStatus("起動失敗", "error");
      startOverlay.hidden = false;
      startBtn.disabled = false;
      startBtn.textContent = "もう一度試す";
      startHint.textContent = message
        ? `エラー: ${message}`
        : "アバターの起動に失敗しました。もう一度タップしてください。";
      return;
    }
    if (status === "Ready") {
      presenterReady = true;
      isLaunching = false;
      startOverlay.hidden = true;
      chatHud.hidden = false;
      setStatus("準備完了", "ready");
      presenter.updateCameraAngle?.("fullbody");
      syncControls();

      // Enable AR palm tracking if camera + hand landmarker are ready
      if (cameraStream && handLandmarker) {
        setArTrackingMode(true);
      }

      appendMessage("assistant", GREETING);
      speak(GREETING, { emotion: "joy", intensity: "neutral" }).then(
        (queued) => {
          if (!queued) setSpeaking(false);
        },
      );
    }
  },
);

presenter.addEventListener(
  "PERFORMANCE_STATE",
  (/** @type {CustomEvent<PerformanceStateEvent>} */ e) => {
    const state = e.detail?.state;
    if (state) console.debug("[Palm] PERFORMANCE_STATE:", state);
  },
);

presenter.addEventListener("ALL_PERFORMANCE_FINISHED", () => {
  setSpeaking(false);
});

presenter.addEventListener("CONNECT_KEY_REJECTED", () => {
  setStatus("キーエラー", "error");
  startOverlay.hidden = false;
  startBtn.disabled = false;
  startBtn.textContent = "タップして開始";
  startHint.textContent =
    "Connect APIキーが拒否されました。設定を確認してください。";
});

// ── Speak / Interrupt ──────────────────────────────────────────────────────

async function speak(text, tone = inferEmotion(text)) {
  if (!presenterReady || !text.trim()) return false;
  presenter.setThinking?.(false);
  if (document.hidden) return false;

  showEmotion(tone);
  setSpeaking(true);

  try {
    const result = await presenter.present(text.trim(), tone);
    if (!result?.success) {
      console.error(
        `[Palm] present() failed (${result?.code}): ${result?.message ?? ""}`,
      );
      appendMessage(
        "error",
        `音声再生に失敗しました (${result?.code ?? "unknown"})`,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Palm] present() threw:", err);
    return false;
  }
}

function interruptSpeaking() {
  presenter.interruptPresentation?.();
  setSpeaking(false);
}

stopBtn.addEventListener("click", interruptSpeaking);

document.addEventListener("visibilitychange", () => {
  if (document.hidden && isSpeaking) interruptSpeaking();
});

// ── Chat submission ────────────────────────────────────────────────────────

const toConnectMessages = (turns) =>
  turns.map(({ role, text }) => ({ role, parts: [{ type: "text", text }] }));

const toOpenAiMessages = (turns) =>
  turns.map(({ role, text }) => ({ role, content: text }));

async function sendMessage(rawText) {
  const text = rawText.trim();
  if (!text || isAwaitingReply || isSpeaking || !canChat()) return;

  chatInput.value = "";
  appendMessage("user", text);
  chatHistory.push({ role: "user", text });

  setAwaitingReply(true);
  presenter.setListening?.(false);
  presenter.setThinking?.(true);

  let queued = false;
  try {
    const windowed = chatHistory.slice(-MAX_HISTORY_TURNS);
    let reply = null;

    if (activeChatbotId) {
      const res = await request(`/api/chatbots/${activeChatbotId}/chat`, {
        messages: toConnectMessages(windowed),
      });
      if (res.status === "succeeded" && res.reply_text) {
        reply = res.reply_text.trim();
      } else {
        throw new Error(`chatbot status: ${res.status}`);
      }
    } else if (appConfig?.chat) {
      const res = await request("/api/chat", {
        messages: [
          { role: "system", content: OWN_LLM_SYSTEM_PROMPT },
          ...toOpenAiMessages(windowed),
        ],
      });
      reply = res.choices?.[0]?.message?.content?.trim() || null;
      if (!reply) throw new Error("empty reply from /api/chat");
    }

    if (!reply) throw new Error("返答を取得できませんでした");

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
        ? "クレジットまたはサブスクリプションの上限に達しました。"
        : `返答の取得に失敗しました: ${err.message}`,
    );
    console.error("[Palm] chat error:", err);
  } finally {
    setAwaitingReply(false);
    if (!queued) setSpeaking(false);
  }
}

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendMessage(chatInput.value);
});

// ── Web Speech API voice input ─────────────────────────────────────────────

const SpeechRecognitionCtor =
  window.SpeechRecognition || window.webkitSpeechRecognition || null;
let recognition = null;

if (SpeechRecognitionCtor) {
  micBtn.hidden = false;
  recognition = new SpeechRecognitionCtor();
  recognition.lang = "ja-JP";
  recognition.interimResults = true;
  recognition.continuous = false;

  recognition.addEventListener("start", () => {
    isListening = true;
    micBtn.classList.add("is-listening");
    setStatus("聞いています…", "busy");
    presenter.setListening?.(true);
  });

  recognition.addEventListener("result", (event) => {
    let transcript = "";
    let isFinal = false;
    for (let i = event.resultIndex; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
      if (event.results[i].isFinal) isFinal = true;
    }
    chatInput.value = transcript;
    if (isFinal && transcript.trim()) {
      stopListening();
      sendMessage(transcript);
    }
  });

  recognition.addEventListener("error", (event) => {
    console.warn("[Palm] SpeechRecognition error:", event.error);
    stopListening();
  });

  recognition.addEventListener("end", () => {
    stopListening();
  });

  micBtn.addEventListener("click", () => {
    if (isAwaitingReply || isSpeaking) return;
    if (isListening) {
      recognition.stop();
    } else {
      try {
        recognition.start();
      } catch (err) {
        console.warn("[Palm] recognition.start failed:", err);
      }
    }
  });
}

function stopListening() {
  if (!isListening) return;
  isListening = false;
  micBtn.classList.remove("is-listening");
  presenter.setListening?.(false);
  if (presenterReady && !isAwaitingReply && !isSpeaking) {
    setStatus("待機中", "ready");
  }
}

// ── Target resolution (built-in catalog avatar + transparent scene + voice)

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
  } catch (err) {
    console.warn("[Palm] Catalog lookup fallback to fixedTarget:", err);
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
  startBtn.textContent = "起動中…";
  setStatus("接続中…", "busy");

  try {
    // Must run directly inside the tap gesture for iOS Safari autoplay policy
    await presenter.resumeAudioPlayback?.();

    // Start camera & Hand Landmarker in parallel with connect key fetch.
    // Camera / MediaPipe failures degrade gracefully to fixed overlay mode.
    const [keyRes] = await Promise.all([
      request("/api/connect-key"),
      startCamera("environment").catch((err) => {
        console.warn("[Palm] Camera unavailable, using fixed mode:", err);
      }),
      initHandLandmarker().catch((err) => {
        console.warn("[Palm] Hand Landmarker unavailable, using fixed mode:", err);
      }),
    ]);

    await presenter.initializeWithConnectKey(keyRes.connect_key, selectedTarget);
  } catch (err) {
    console.error("[Palm] Launch failed:", err);
    isLaunching = false;
    startBtn.disabled = false;
    startBtn.textContent = "もう一度試す";
    startHint.textContent = `起動エラー: ${err.message}`;
    setStatus("エラー", "error");
  }
});

// ── Bootstrap ──────────────────────────────────────────────────────────────

async function bootstrap() {
  setStatus("設定確認中…", "busy");
  try {
    appConfig = await request("/api/config");
    if (appConfig.mock) {
      throw new Error("モックモードではアバターを起動できません");
    }

    activeChatbotId = appConfig.chatbotId ?? null;

    if (!canChat()) {
      prereqNotice.innerHTML =
        'チャットボットが未作成です。<a href="/demos/studio/" target="_blank" rel="noopener">Studio</a> で手のひらアシスタント用のボットを作成してから再読み込みしてください（AR表示の確認だけならこのまま開始できます）。';
      prereqNotice.hidden = false;
    }

    const [target] = await Promise.all([
      resolvePalmTarget(appConfig),
      loadPresenterEngine(appConfig.presenterUrl).then(() => {
        presenterEngineReady = true;
      }),
    ]);

    selectedTarget = target;
    if (!selectedTarget?.avatarId || !selectedTarget?.sceneId) {
      throw new Error("アバターまたは透明シーンの取得に失敗しました");
    }

    startBtn.disabled = false;
    startBtn.textContent = "タップして開始";
    setStatus("準備OK", "ready");
  } catch (err) {
    console.error("[Palm] Bootstrap failed:", err);
    startBtn.disabled = true;
    startBtn.textContent = "起動できません";
    startHint.textContent = err.message;
    setStatus("エラー", "error");
  }
}

await bootstrap();
