/**
 * Palm Companion — AR手のひらアシスタント (Stage A)
 *
 * Zero-dependency ESM client built on Perxona Connect Kit:
 *   - Explicit tap-to-start to unlock audio (iOS Safari) and avoid wasting credits
 *   - Transparent background scene (`background:transparent` tag) + fullbody framing
 *   - Text + Web Speech API voice input with `setListening()`
 *   - Conversation via Connect Chatbot (`POST /api/chatbots/:id/chat`) or own LLM (`/api/chat`)
 *   - Lightweight emotion inference passed to `presenter.present(text, { emotion, intensity })`
 */

/** @typedef {import('@perxona/presenter-types').PresenterStatusEvent} PresenterStatusEvent */
/** @typedef {import('@perxona/presenter-types').PerformanceStateEvent} PerformanceStateEvent */

// ── DOM refs ───────────────────────────────────────────────────────────────

/** @type {HTMLElement & import('@perxona/presenter-types').IPresentationWidget} */
const presenter = document.getElementById("presenter");
const startOverlay = document.getElementById("start-overlay");
const startBtn = /** @type {HTMLButtonElement} */ (
  document.getElementById("start-btn")
);
const startHint = document.getElementById("start-hint");
const prereqNotice = document.getElementById("prereq-notice");

const statusDot = document.getElementById("status-dot");
const statusBadge = document.getElementById("status-badge");
const emotionBadge = document.getElementById("emotion-badge");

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

/** @type {{ role: "user" | "assistant", text: string }[]} */
const chatHistory = [];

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

/**
 * Infer a Perxona EmotionCategory + intensity from reply text.
 * Valid emotions: joy, excitement, admiration, caring, gratitude, sadness,
 * disappointment, annoyance, embarrassment, curiosity, surprise, realization, confusion.
 * @param {string} text
 * @returns {{ emotion: string, intensity: "low" | "neutral" | "high" }}
 */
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

// ── Presenter events (must be registered BEFORE initializeWithConnectKey) ──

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
      // Full-body framing so feet can stand on the palm in Stage B
      presenter.updateCameraAngle?.("fullbody");
      syncControls();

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

// ── Target resolution (transparent scene + matching Japanese voice) ────────

async function resolvePalmTarget(cfg) {
  const base = cfg.fixedTarget ?? {};
  try {
    const [scenesRes, voicesRes] = await Promise.all([
      request("/api/scenes"),
      request("/api/voices"),
    ]);
    const scenes = scenesRes.items ?? [];
    const voices = voicesRes.items ?? [];

    const transparentScene = scenes.find((s) =>
      Array.isArray(s.tags) && s.tags.includes("background:transparent"),
    );

    // Prefer a friendly Japanese-capable female voice to match the default female avatar
    const preferredVoice =
      voices.find((v) => /female.*cute and kind/i.test(v.name) && v.languages?.includes("ja")) ||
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
  if (isLaunching || !presenterEngineReady || !selectedTarget?.avatarId || !selectedTarget?.sceneId) {
    return;
  }
  isLaunching = true;
  startBtn.disabled = true;
  startBtn.textContent = "起動中…";
  setStatus("接続中…", "busy");

  try {
    // Must be called directly inside the tap gesture for iOS Safari autoplay policy
    await presenter.resumeAudioPlayback?.();
    const { connect_key: connectKey } = await request("/api/connect-key");
    await presenter.initializeWithConnectKey(connectKey, selectedTarget);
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
        'チャットボットが未作成です。<a href="/demos/studio/" target="_blank" rel="noopener">Studio</a> で手のひらアシスタント用のボットを作成してから再読み込みしてください（アバター表示の確認だけならこのまま開始できます）。';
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
