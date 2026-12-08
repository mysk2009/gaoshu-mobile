import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import Markdown from "./Markdown";
import AiModeSwitches from "./AiModeSwitches";
import ImageImportDiagnostic, {
  imageImportErrorMessage,
} from "./ImageImportDiagnostic";
import { extractDocument } from "../lib/documentText";
import { showToast } from "../lib/feedback";
import useFilePickerFallback from "../lib/useFilePickerFallback";
import {
  createImportDiagnostic,
  failImportDiagnostic,
  finishImportDiagnostic,
  MAX_IMPORT_IMAGE_BYTES,
  prepareImageForImport,
  updateImportDiagnostic,
} from "../lib/imageImport";
import {
  chatWithAssistant,
  probeVision,
  readLlmConfig,
  unsupportedVisionMessage,
} from "../lib/llm";
import {
  getAiThinking,
  getAiWeb,
  getLlm,
  setAiThinking,
  setAiWeb,
} from "../lib/store";

const AGENT_NAME = "拾阶";
const WELCOME = "嗨，我是拾阶。想问什么，直接说。";
const MAX_IMAGE_SIDE = 1280;
const MAX_TOTAL_IMAGE_BYTES = 40 * 1024 * 1024;
const TOTAL_IMAGE_LIMIT_MESSAGE = "一次选的图太多了，分两次发吧";
const COMPOSER_MIN_HEIGHT = 76;
const COMPOSER_MAX_HEIGHT = 140;
const SESSIONS_KEY = "homechat.sessions.v1";
const ACTIVE_SESSION_KEY = "homechat.active.v1";
const MAX_SESSIONS = 50;
const MAX_SESSION_MESSAGES = 200;
const NEW_SESSION_TITLE = "新对话";
const SUGGESTIONS = [
  "今天有点累，陪我聊聊",
  "这道题从哪下手",
  "专业以后能干什么",
];

function traceAttachment(step, detail = {}) {
  if (!globalThis.__GAOSHU_QA_TRACE__) return;
  console.info(
    `[shijie-attachment] ${step} ${JSON.stringify({ at: performance.now(), ...detail })}`,
  );
}

function showVisionModelDialog(model) {
  document.querySelector("[data-vision-model-dialog]")?.remove();
  const layer = document.createElement("div");
  layer.className = "vision-model-dialog-layer";
  layer.dataset.visionModelDialog = "";
  layer.innerHTML = `
    <div class="vision-model-dialog" role="dialog" aria-modal="true" aria-labelledby="vision-model-dialog-title">
      <span class="vision-model-dialog-icon" aria-hidden="true">▧</span>
      <h3 id="vision-model-dialog-title">当前模型不支持看图</h3>
      <p></p>
      <div class="vision-model-dialog-actions">
        <button type="button" class="btn btn-primary btn-sm" data-go-settings>去设置换模型</button>
        <button type="button" class="btn btn-sm" data-close-dialog>不附图，直接提问</button>
      </div>
    </div>
  `;
  layer.querySelector("p").textContent = unsupportedVisionMessage(model);
  document.body.appendChild(layer);

  const close = () => layer.remove();
  layer.querySelector("[data-close-dialog]").addEventListener("click", close);
  layer.querySelector("[data-go-settings]").addEventListener("click", () => {
    close();
    window.history.pushState({}, "", "/settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  layer.addEventListener("click", (event) => {
    if (event.target === layer) close();
  });
  layer.querySelector("[data-go-settings]").focus();
}

function keepRecentMessages(messages) {
  return messages.slice(-MAX_SESSION_MESSAGES);
}

function createSessionId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `shijie-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function createSession(now = Date.now()) {
  return {
    id: createSessionId(),
    title: NEW_SESSION_TITLE,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function sortSessions(sessions) {
  return [...sessions].sort((left, right) => right.updatedAt - left.updatedAt);
}

function titleFromText(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  return Array.from(normalized).slice(0, 20).join("") || NEW_SESSION_TITLE;
}

function storedMessage(message) {
  const result = {
    role: message.role,
    content: String(message.content || ""),
  };
  if (message.images?.length) {
    result.images = message.images.map(() => ({ hasImage: true }));
  }
  const documentName = message.docName || message.document?.name;
  if (documentName) result.docName = String(documentName);
  return result;
}

function hydrateMessage(message) {
  const images = Array.isArray(message?.images)
    ? message.images.map((image) => (
      image?.url
        ? {
          url: String(image.url),
          name: String(image.name || "图片"),
          width: Number(image.width || 0),
          height: Number(image.height || 0),
        }
        : { hasImage: true }
    ))
    : [];
  return {
    role: message?.role === "assistant" ? "assistant" : "user",
    content: String(message?.content || ""),
    ...(images.length ? { images } : {}),
    ...(message?.docName ? { docName: String(message.docName) } : {}),
  };
}

function serializeSessions(sessions) {
  return sessions.slice(0, MAX_SESSIONS).map((session) => ({
    id: session.id,
    title: session.title || NEW_SESSION_TITLE,
    createdAt: Number(session.createdAt) || Date.now(),
    updatedAt: Number(session.updatedAt) || Date.now(),
    messages: keepRecentMessages(session.messages || []).map(storedMessage),
  }));
}

function loadChatState() {
  let raw = "";
  try {
    raw = window.localStorage.getItem(SESSIONS_KEY) || "";
  } catch (error) {
    raw = "";
  }

  let parsed = [];
  try {
    const value = raw ? JSON.parse(raw) : [];
    if (Array.isArray(value)) parsed = value;
  } catch (error) {
    parsed = [];
  }

  const normalized = parsed
    .filter((session) => session && typeof session === "object")
    .map((session, index) => {
      const fallbackTime = Date.now() - index;
      return {
        id: String(session.id || createSessionId()),
        title: String(session.title || NEW_SESSION_TITLE),
        createdAt: Number(session.createdAt) || fallbackTime,
        updatedAt: Number(session.updatedAt) || fallbackTime,
        messages: keepRecentMessages(
          Array.isArray(session.messages) ? session.messages : [],
        ).map(hydrateMessage),
      };
    });

  const overflow = Math.max(0, normalized.length - MAX_SESSIONS);
  let sessions = sortSessions(normalized).slice(0, MAX_SESSIONS);
  let activeId = "";
  try {
    activeId = window.localStorage.getItem(ACTIVE_SESSION_KEY) || "";
  } catch (error) {
    activeId = "";
  }
  if (!sessions.length) sessions = [createSession()];
  if (!sessions.some((session) => session.id === activeId)) {
    activeId = sessions[0].id;
  }

  return {
    sessions,
    activeId,
    notice: overflow ? `对话已达 ${MAX_SESSIONS} 个上限，已自动删除最旧对话` : "",
  };
}

function relativeSessionTime(value) {
  const date = new Date(Number(value));
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const thatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (thatDay === today) return "今天";
  if (thatDay === today - 24 * 60 * 60 * 1000) return "昨天";
  return date.toLocaleDateString("zh-CN", {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "numeric",
    day: "numeric",
  });
}

async function compressImage(file, onStage) {
  const prepared = await prepareImageForImport(file, {
    maxSide: MAX_IMAGE_SIDE,
    quality: 0.86,
    maxOutputBytes: 3 * 1024 * 1024,
    minSide: 240,
    toDataUrl: true,
    onStage,
  });
  onStage?.({ step: 5, label: "加入待发送", status: "running" });
  const config = readLlmConfig();
  const capability = await probeVision(config);
  if (capability.vision === false && capability.reason === "当前模型不支持图片输入") {
    showVisionModelDialog(config.model);
    const error = new Error(unsupportedVisionMessage(config.model));
    error.step = 5;
    error.stepLabel = "加入待发送";
    throw error;
  }
  return {
    url: prepared.dataUrl,
    name: prepared.name,
    width: prepared.width,
    height: prepared.height,
    sourceBytes: prepared.sourceBytes,
    visionWarning: capability.vision === true ? "" : "模型可能看不到这张图",
  };
}

function requestMessages(messages) {
  return messages.map((message) => {
    const documentText = message.document
      ? `\n\n【附件文档：${message.document.name}${message.document.truncated ? "（已截断到 2 万字）" : ""}。以下是从文件中提取的正文，请直接基于正文回答】\n${message.document.text}`
      : "";
    const availableImages = (message.images || []).filter((image) => image?.url);
    return {
      role: message.role,
      content: `${message.content || ""}${documentText}`,
      ...(availableImages.length ? { images: availableImages } : {}),
    };
  });
}

function ChatMessage({ message, onPreview }) {
  return (
    <div className={`shijie-message shijie-message-${message.role}`}>
      {message.role === "assistant" && <span className="shijie-message-avatar" aria-hidden="true">✦</span>}
      <div className="shijie-bubble">
        {message.images?.length > 0 && (
          <div className="shijie-message-images">
            {message.images.map((image, index) => (
              image.url ? (
                <button
                  key={`${image.name}-${index}`}
                  type="button"
                  className="shijie-image-thumb"
                  onClick={() => onPreview(image)}
                  aria-label={`查看大图：${image.name}`}
                >
                  <img src={image.url} alt={image.name} />
                </button>
              ) : (
                <div
                  key={`history-image-${index}`}
                  className="shijie-image-placeholder"
                >
                  <span aria-hidden="true">▧</span>
                  <small>历史里的图片不再显示</small>
                </div>
              )
            ))}
          </div>
        )}
        {message.document && (
          <div className="shijie-document-chip">
            <span aria-hidden="true">📄</span>
            <span>
              <strong>{message.document.name}</strong>
              <small>
                {message.document.chars.toLocaleString("zh-CN")} 字
                {message.document.truncated ? " · 已截断到 2 万字" : ""}
              </small>
            </span>
          </div>
        )}
        {!message.document && message.docName && (
          <div className="shijie-document-chip shijie-document-chip-history">
            <span aria-hidden="true">▤</span>
            <span>
              <strong>{message.docName}</strong>
              <small>历史里的文档内容已从本机记录中清理</small>
            </span>
          </div>
        )}
        {message.role === "assistant"
          ? <Markdown text={message.content} />
          : message.content && <span className="shijie-user-text">{message.content}</span>}
        {message.role === "user" && message.visionWarning && (
          <span className="shijie-vision-warning">{message.visionWarning}</span>
        )}
      </div>
    </div>
  );
}

function ChatListIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 7.5h14M5 12h10M5 16.5h7" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 16.8-.8 3 3-.8L18.4 7.8l-2.2-2.2L5 16.8Z" />
      <path d="m14.9 6.9 2.2 2.2" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 8.2h10l-.7 10.3H7.7L7 8.2Z" />
      <path d="M5.8 8.2h12.4M9.2 8.2V5.6h5.6v2.6M10 11.5v4.3M14 11.5v4.3" />
    </svg>
  );
}

export default function ShijieChat() {
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [chatState, setChatState] = useState(loadChatState);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [renamingId, setRenamingId] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [images, setImages] = useState([]);
  const [documentAttachment, setDocumentAttachment] = useState(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [attachmentProgress, setAttachmentProgress] = useState(null);
  const [imageDiagnostic, setImageDiagnostic] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);
  const [web, setWeb] = useState(() => getAiWeb());
  const [thinking, setThinking] = useState(() => getAiThinking());
  const backdropRef = useRef(null);
  const inputRef = useRef(null);
  const messagesRef = useRef(null);
  const initialNoticeRef = useRef(chatState.notice);
  const storageErrorShownRef = useRef(false);
  const externalKeyboardHeightRef = useRef(0);
  const sessions = chatState.sessions;
  const activeSession = sessions.find((session) => session.id === chatState.activeId)
    || sessions[0];
  const activeSessionId = activeSession?.id || "";
  const messages = activeSession?.messages || [];

  useEffect(() => {
    if (!initialNoticeRef.current) return;
    showToast(initialNoticeRef.current);
    initialNoticeRef.current = "";
  }, []);

  useEffect(() => {
    const previousKeyboardHandler = window.__gaoshuKeyboard;
    const applyKeyboardHeight = (value) => {
      const parsed = Number(value);
      const height = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
      externalKeyboardHeightRef.current = height;
      backdropRef.current?.style.setProperty(
        "--shijie-external-keyboard-height",
        `${height}px`,
      );
      window.requestAnimationFrame(() => {
        if (messagesRef.current) {
          messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
        }
      });
      return height;
    };

    window.__gaoshuKeyboard = applyKeyboardHeight;
    return () => {
      if (window.__gaoshuKeyboard === applyKeyboardHeight) {
        if (previousKeyboardHandler) {
          window.__gaoshuKeyboard = previousKeyboardHandler;
        } else {
          delete window.__gaoshuKeyboard;
        }
      }
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SESSIONS_KEY, JSON.stringify(serializeSessions(sessions)));
      window.localStorage.setItem(ACTIVE_SESSION_KEY, activeSessionId);
      storageErrorShownRef.current = false;
    } catch (error) {
      if (!storageErrorShownRef.current) {
        storageErrorShownRef.current = true;
        showToast("本机存储空间不足，部分对话可能无法保存");
      }
    }
  }, [sessions, activeSessionId]);

  useEffect(() => {
    if (!open) return undefined;
    const previousBodyOverflow = document.body.style.overflow;
    const previousRootOverflow = document.documentElement.style.overflow;
    document.documentElement.classList.add("shijie-chat-open");
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    const timer = window.setTimeout(
      () => inputRef.current?.focus({ preventScroll: true }),
      80,
    );
    const onKey = (event) => {
      if (event.key === "Escape") {
        if (previewImage) setPreviewImage(null);
        else if (sessionsOpen) setSessionsOpen(false);
        else setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousBodyOverflow;
      document.documentElement.style.overflow = previousRootOverflow;
      document.documentElement.classList.remove("shijie-chat-open");
    };
  }, [open, previewImage, sessionsOpen]);

  useEffect(() => {
    if (!open) return undefined;
    const backdrop = backdropRef.current;
    if (!backdrop) return undefined;

    let frame = 0;
    const syncViewport = () => {
      frame = 0;
      const viewport = window.visualViewport;
      const viewportHeight = Math.max(1, viewport?.height ?? window.innerHeight);
      const viewportTop = Math.max(0, viewport?.offsetTop ?? 0);
      const keyboardHeight = viewport
        ? Math.max(0, window.innerHeight - viewportHeight - viewportTop)
        : 0;

      backdrop.style.setProperty("--shijie-viewport-top", `${viewportTop}px`);
      backdrop.style.setProperty("--shijie-viewport-height", `${viewportHeight}px`);
      backdrop.style.setProperty("--shijie-keyboard-height", `${keyboardHeight}px`);
      backdrop.style.setProperty(
        "--shijie-external-keyboard-height",
        `${externalKeyboardHeightRef.current}px`,
      );

      if (document.activeElement === inputRef.current) {
        window.requestAnimationFrame(() => {
          if (messagesRef.current) {
            messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
          }
        });
      }
    };
    const scheduleViewportSync = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(syncViewport);
    };

    window.visualViewport?.addEventListener("resize", scheduleViewportSync);
    window.visualViewport?.addEventListener("scroll", scheduleViewportSync);
    window.addEventListener("resize", scheduleViewportSync);
    syncViewport();

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.visualViewport?.removeEventListener("resize", scheduleViewportSync);
      window.visualViewport?.removeEventListener("scroll", scheduleViewportSync);
      window.removeEventListener("resize", scheduleViewportSync);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const textarea = inputRef.current;
    if (!textarea) return undefined;

    const resize = () => {
      const borderHeight = textarea.offsetHeight - textarea.clientHeight;
      textarea.style.height = "auto";
      const contentHeight = textarea.scrollHeight + borderHeight;
      textarea.style.height = `${
        Math.min(
          COMPOSER_MAX_HEIGHT,
          Math.max(COMPOSER_MIN_HEIGHT, contentHeight),
        )
      }px`;
      textarea.style.overflowY = contentHeight > COMPOSER_MAX_HEIGHT
        ? "auto"
        : "hidden";
    };

    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [input, open]);

  useEffect(() => {
    if (!open) return undefined;
    const frame = window.requestAnimationFrame(() => {
      if (messagesRef.current) {
        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, activeSessionId]);

  const resetComposer = () => {
    setInput("");
    setError("");
    setImages([]);
    setDocumentAttachment(null);
    setPreviewImage(null);
  };

  const openChat = () => {
    setError("");
    setSessionsOpen(false);
    setOpen(true);
  };

  const createNewSession = () => {
    if (sending) return;
    const nextSession = createSession();
    const merged = sortSessions([...sessions, nextSession]);
    const trimmed = merged.slice(0, MAX_SESSIONS);
    setChatState({
      sessions: trimmed,
      activeId: nextSession.id,
      notice: "",
    });
    resetComposer();
    setSessionsOpen(false);
    setRenamingId("");
    if (merged.length > MAX_SESSIONS) {
      showToast(`对话已达 ${MAX_SESSIONS} 个上限，已自动删除最旧对话`);
    }
  };

  const switchSession = (id) => {
    if (sending || !id) return;
    setChatState((current) => ({ ...current, activeId: id, notice: "" }));
    resetComposer();
    setSessionsOpen(false);
    setRenamingId("");
  };

  const startRename = (session) => {
    setRenamingId(session.id);
    setRenameValue(session.title || NEW_SESSION_TITLE);
  };

  const finishRename = (id) => {
    const title = String(renameValue || "").replace(/\s+/g, " ").trim();
    if (title) {
      const now = Date.now();
      setChatState((current) => ({
        ...current,
        sessions: sortSessions(current.sessions.map((session) => (
          session.id === id ? { ...session, title, updatedAt: now } : session
        ))),
        notice: "",
      }));
    }
    setRenamingId("");
    setRenameValue("");
  };

  const deleteSession = (session) => {
    if (sending) return;
    const title = session.title || NEW_SESSION_TITLE;
    if (!window.confirm(`确定删除「${title}」？删除后不可恢复。`)) return;

    const remaining = sortSessions(
      sessions.filter((item) => item.id !== session.id),
    );
    const replacement = remaining.length ? remaining : [createSession()];
    const wasActive = session.id === activeSessionId;
    const nextActiveId = wasActive
      ? replacement[0].id
      : (replacement.some((item) => item.id === activeSessionId)
        ? activeSessionId
        : replacement[0].id);
    setChatState({
      sessions: replacement,
      activeId: nextActiveId,
      notice: "",
    });
    setRenamingId("");
    if (wasActive) resetComposer();
  };

  const goSettings = () => {
    setOpen(false);
    nav("/settings");
  };

  const toggleWeb = () => {
    const next = !web;
    setWeb(next);
    setAiWeb(next, "chat");
  };

  const toggleThinking = () => {
    const next = !thinking;
    setThinking(next);
    setAiThinking("chat", next);
  };

  const pickerFallback = useFilePickerFallback(
    (input) => {
      chooseImages({ currentTarget: input, target: input });
    },
    () => {
      let diagnostic = createImportDiagnostic("chat", [{}]);
      const error = new Error("相册已经返回，但没有收到 File 对象");
      error.name = "NotReadableError";
      error.step = 1;
      diagnostic = failImportDiagnostic(diagnostic, 0, error, 1);
      setImageDiagnostic(diagnostic);
      const message = "没收到图片，请重新选择";
      setError(message);
      showToast(message, 5200);
    },
  );

  const chooseImages = async (event) => {
    pickerFallback.clear();
    const input = event.currentTarget;
    const files = Array.from(event.target.files || []);
    traceAttachment("chooseImages:start", {
      count: files.length,
      files: files.map((file) => ({
        name: file.name,
        size: file.size,
        type: file.type,
      })),
    });
    if (!files.length) {
      input.value = "";
      setError("没读到文件，请重新选择图片");
      traceAttachment("chooseImages:empty");
      return;
    }
    if (attachmentBusy) {
      input.value = "";
      setError("正在处理上一个附件，请稍等");
      traceAttachment("chooseImages:busy");
      return;
    }
    let diagnostic = createImportDiagnostic("chat", files);
    setImageDiagnostic(diagnostic);
    setAttachmentBusy(true);
    setAttachmentProgress({ done: 0, total: files.length });
    setError("");
    try {
      const compressed = [];
      const failures = [];
      let totalBytes = images.reduce(
        (total, image) => total + Math.max(0, Number(image.sourceBytes || 0)),
        0,
      );
      let totalLimitHit = false;
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        const stage = (event) => {
          setImageDiagnostic((current) => (
            updateImportDiagnostic(current, index, event)
          ));
        };
        if (
          file.size <= MAX_IMPORT_IMAGE_BYTES
          && totalBytes + file.size > MAX_TOTAL_IMAGE_BYTES
        ) {
          const error = new Error(TOTAL_IMAGE_LIMIT_MESSAGE);
          error.name = "TotalSizeLimitError";
          error.step = 2;
          error.stepLabel = "准备导入";
          failures.push({ name: file.name, message: TOTAL_IMAGE_LIMIT_MESSAGE });
          for (let rest = index; rest < files.length; rest += 1) {
            setImageDiagnostic((current) => (
              failImportDiagnostic(current, rest, error, 2)
            ));
          }
          totalLimitHit = true;
          traceAttachment("chooseImages:total-size-limit", {
            currentBytes: totalBytes,
            fileSize: file.size,
            rejected: files.length - index,
            limitBytes: MAX_TOTAL_IMAGE_BYTES,
          });
          break;
        }
        traceAttachment("chooseImages:compress-start", { name: file.name });
        try {
          const image = await compressImage(file, stage);
          compressed.push(image);
          totalBytes += Math.max(0, Number(image.sourceBytes || 0));
          setImageDiagnostic((current) => (
            updateImportDiagnostic(current, index, {
              step: 5,
              label: "加入待发送",
              status: "ok",
              detail: `${image.width}x${image.height}；已生成缩略图`,
            })
          ));
          setImageDiagnostic((current) => (
            finishImportDiagnostic(current, index, "success")
          ));
          traceAttachment("chooseImages:compress-done", {
            name: image.name,
            width: image.width,
            height: image.height,
          });
        } catch (cause) {
          failures.push({
            name: file.name,
            message: imageImportErrorMessage(cause, file),
          });
          setImageDiagnostic((current) => (
            failImportDiagnostic(current, index, cause, 2)
          ));
          traceAttachment("chooseImages:file-catch", {
            index,
            name: file.name,
            message: cause?.message || String(cause),
            stack: cause?.stack || "",
          });
        }
        setAttachmentProgress({ done: index + 1, total: files.length });
      }
      if (compressed.length) {
        setImages((current) => [...current, ...compressed]);
      }
      let summary = "";
      if (totalLimitHit) {
        summary = compressed.length
          ? `成功添加 ${compressed.length} 张；${TOTAL_IMAGE_LIMIT_MESSAGE}`
          : TOTAL_IMAGE_LIMIT_MESSAGE;
      } else if (failures.length) {
        const first = failures[0];
        summary = compressed.length
          ? `成功 ${compressed.length} 张，失败 ${failures.length} 张：${first.name}: ${first.message}`
          : first.message;
      }
      if (summary) {
        setError(summary);
        showToast(summary, 5200);
      }
      traceAttachment("chooseImages:state-ready", {
        added: compressed.length,
        next: images.length + compressed.length,
      });
    } finally {
      setAttachmentBusy(false);
      setAttachmentProgress(null);
      input.value = "";
      traceAttachment("chooseImages:finally");
    }
  };

  const chooseDocument = async (event) => {
    const input = event.currentTarget;
    const file = event.target.files?.[0];
    if (!file) {
      input.value = "";
      setError("没读到文件，请重新选择文档");
      return;
    }
    if (attachmentBusy) {
      input.value = "";
      setError("正在处理上一个附件，请稍等");
      return;
    }
    setAttachmentBusy(true);
    setError("");
    try {
      setDocumentAttachment(await extractDocument(file));
    } catch (cause) {
      setError(`文档读取失败：${cause?.message || "请换一份试试"}`);
    } finally {
      setAttachmentBusy(false);
      input.value = "";
    }
  };

  const send = async (rawText = input) => {
    const text = String(rawText || "").trim();
    if (
      !activeSessionId
      || (!text && images.length === 0 && !documentAttachment)
      || sending
      || attachmentBusy
    ) return;

    if (!String(getLlm()?.key || "").trim()) {
      setError(`还没填 AI Key。去设置页填一下，就能和${AGENT_NAME}聊天了。`);
      return;
    }

    const fallbackText = documentAttachment
      ? (images.length ? "请看看我发的图片，再读一下这份文档。" : "请读一下这份文档。")
      : "请看看这张图片。";
    const userText = text || fallbackText;
    inputRef.current?.blur();
    const next = keepRecentMessages([
      ...messages,
      {
        role: "user",
        content: userText,
        images,
        document: documentAttachment,
      },
    ]);
    const now = Date.now();
    setChatState((current) => ({
      ...current,
      sessions: sortSessions(current.sessions.map((session) => (
        session.id === activeSessionId
          ? {
            ...session,
            title: session.title === NEW_SESSION_TITLE
              ? titleFromText(userText)
              : session.title,
            updatedAt: now,
            messages: next,
          }
          : session
      ))),
      notice: "",
    }));
    resetComposer();
    setSending(true);
    window.requestAnimationFrame(() => {
      if (messagesRef.current) {
        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
      }
    });
    try {
      const reply = await chatWithAssistant(
        requestMessages(next),
        { web, thinking },
      );
      const repliedAt = Date.now();
      setChatState((current) => ({
        ...current,
        sessions: sortSessions(current.sessions.map((session) => (
          session.id === activeSessionId
            ? {
              ...session,
              updatedAt: repliedAt,
              messages: keepRecentMessages([
                ...session.messages,
                { role: "assistant", content: reply },
              ]),
            }
            : session
        ))),
        notice: "",
      }));
    } catch (cause) {
      const message = cause?.message || "暂时没连上，请稍后再试";
      setError(message);
      if (thinking) showToast(`深度思考请求失败：${message}`, 4200);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  return (
    <>
      <button
        type="button"
        className="shijie-entry"
        data-floating-bottom
        onClick={openChat}
        aria-haspopup="dialog"
        aria-label={`打开${AGENT_NAME}聊天`}
      >
        <span className="shijie-entry-orb" aria-hidden="true">✦</span>
        <span className="shijie-entry-copy">
          <strong>{AGENT_NAME}</strong>
          <small>聊两句</small>
        </span>
      </button>

      {open && createPortal(
        <div
          className="shijie-backdrop"
          ref={backdropRef}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <section
            className="shijie-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="shijie-title"
          >
            <div className="shijie-panel-inner">
              <header className="shijie-header">
                <div className="shijie-header-main">
                  <button
                    type="button"
                    className="shijie-sessions-toggle"
                    onClick={() => setSessionsOpen((current) => !current)}
                    aria-expanded={sessionsOpen}
                    aria-controls="shijie-session-drawer"
                    aria-label="打开对话列表"
                    title="对话列表"
                  >
                    <ChatListIcon />
                    <span>对话</span>
                  </button>
                  <div className="shijie-brand">
                    <span className="shijie-avatar" aria-hidden="true">✦</span>
                    <div>
                      <h2 id="shijie-title">{AGENT_NAME}</h2>
                      <p><span aria-hidden="true" />在线 · 随时聊</p>
                    </div>
                  </div>
                </div>
                <div className="shijie-header-actions">
                  <button
                    type="button"
                    className="shijie-close"
                    onClick={() => setOpen(false)}
                    aria-label="关闭聊天"
                  >
                    ×
                  </button>
                </div>
              </header>

              {sessionsOpen && (
                <>
                  <button
                    type="button"
                    className="shijie-drawer-scrim"
                    onClick={() => setSessionsOpen(false)}
                    aria-label="关闭对话列表"
                  />
                  <aside
                    id="shijie-session-drawer"
                    className="shijie-session-drawer"
                    aria-label="对话列表"
                  >
                    <div className="shijie-drawer-head">
                      <div>
                        <strong>对话</strong>
                        <span>{sessions.length} / {MAX_SESSIONS}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSessionsOpen(false)}
                        aria-label="关闭对话列表"
                      >
                        ×
                      </button>
                    </div>

                    <div className="shijie-session-list">
                      {sessions.map((session) => {
                        const isActive = session.id === activeSessionId;
                        const isRenaming = session.id === renamingId;
                        return (
                          <div
                            className={`shijie-session-row${isActive ? " is-active" : ""}`}
                            key={session.id}
                          >
                            {isRenaming ? (
                              <input
                                className="shijie-session-rename"
                                value={renameValue}
                                onChange={(event) => setRenameValue(event.target.value)}
                                onBlur={() => finishRename(session.id)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    finishRename(session.id);
                                  }
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    setRenamingId("");
                                    setRenameValue("");
                                  }
                                }}
                                maxLength={40}
                                aria-label="对话名称"
                                autoFocus
                              />
                            ) : (
                              <button
                                type="button"
                                className="shijie-session-main"
                                onClick={() => switchSession(session.id)}
                                disabled={sending}
                                aria-current={isActive ? "page" : undefined}
                              >
                                <span title={session.title}>
                                  {session.title || NEW_SESSION_TITLE}
                                </span>
                                <time dateTime={new Date(session.updatedAt).toISOString()}>
                                  {relativeSessionTime(session.updatedAt)}
                                </time>
                              </button>
                            )}
                            <div className="shijie-session-actions">
                              <button
                                type="button"
                                onClick={() => startRename(session)}
                                disabled={sending || isRenaming}
                                aria-label={`重命名「${session.title || NEW_SESSION_TITLE}」`}
                                title="重命名"
                              >
                                <PencilIcon />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteSession(session)}
                                disabled={sending}
                                aria-label={`删除「${session.title || NEW_SESSION_TITLE}」`}
                                title="删除"
                              >
                                <TrashIcon />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="shijie-drawer-foot">
                      <button
                        type="button"
                        onClick={createNewSession}
                        disabled={sending}
                      >
                        <span aria-hidden="true">+</span>
                        新对话
                      </button>
                    </div>
                  </aside>
                </>
              )}

              <div className="shijie-context">
                <span className="shijie-context-note">只保存在本机</span>
                <AiModeSwitches
                  thinking={thinking}
                  web={web}
                  busy={sending}
                  onToggleThinking={toggleThinking}
                  onToggleWeb={toggleWeb}
                  className="shijie-mode-switches"
                />
              </div>

              <div className="shijie-messages" ref={messagesRef} aria-live="polite">
                <div className="shijie-day">今天</div>
                <div className="shijie-message shijie-message-assistant">
                  <span className="shijie-message-avatar" aria-hidden="true">✦</span>
                  <div className="shijie-bubble">{WELCOME}</div>
                </div>

                {messages.map((message, index) => (
                  <ChatMessage
                    key={`${message.role}-${index}`}
                    message={message}
                    onPreview={setPreviewImage}
                  />
                ))}

                {messages.length === 0 && (
                  <div className="shijie-suggestions" aria-label="话题建议">
                    {SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => {
                          setInput(suggestion);
                        }}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}

                {sending && (
                  <div className="shijie-message shijie-message-assistant">
                    <span className="shijie-message-avatar" aria-hidden="true">✦</span>
                    <div className="shijie-typing" role="status">
                      <span /><span /><span />
                      <em>正在回复…</em>
                    </div>
                  </div>
                )}

                {error && (
                  <div className="shijie-error" role="alert">
                    <span>{error}</span>
                    {error.includes("AI Key") && (
                      <button type="button" onClick={goSettings}>去设置</button>
                    )}
                  </div>
                )}
              </div>

              <form
                className="shijie-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  send();
                }}
              >
                {(images.length > 0 || documentAttachment || attachmentBusy) && (
                  <div className="shijie-pending" aria-live="polite">
                    {images.map((image, index) => (
                      <div className="shijie-pending-image" key={`${image.name}-${index}`}>
                        <img src={image.url} alt={image.name} />
                        <button
                          type="button"
                          onClick={() => setImages((current) => (
                            current.filter((_, imageIndex) => imageIndex !== index)
                          ))}
                          aria-label={`移除图片 ${image.name}`}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {documentAttachment && (
                      <div className="shijie-pending-document">
                        <span aria-hidden="true">📄</span>
                        <span>
                          <strong>{documentAttachment.name}</strong>
                          <small>
                            {documentAttachment.chars.toLocaleString("zh-CN")} 字
                            {documentAttachment.truncated ? " · 已截断" : ""}
                          </small>
                        </span>
                        <button
                          type="button"
                          onClick={() => setDocumentAttachment(null)}
                          aria-label={`移除文档 ${documentAttachment.name}`}
                        >
                          ×
                        </button>
                      </div>
                    )}
                    {attachmentBusy && (
                      <span className="shijie-attachment-status" role="status">
                        {attachmentProgress
                          ? `正在处理图片 ${attachmentProgress.done} / ${attachmentProgress.total}…`
                          : "正在读取附件…"}
                      </span>
                    )}
                  </div>
                )}
                <textarea
                  ref={inputRef}
                  rows={3}
                  value={input}
                  maxLength={4000}
                  placeholder="想了解什么"
                  onChange={(event) => setInput(event.target.value)}
                  onFocus={() => {
                    window.requestAnimationFrame(() => {
                      if (messagesRef.current) {
                        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
                      }
                    });
                  }}
                  onKeyDown={onKeyDown}
                  aria-label="聊天内容"
                />
                <div className="shijie-composer-row">
                  <div className="shijie-attach-actions">
                    <label
                      className={`shijie-attach-btn${sending || attachmentBusy ? " is-disabled" : ""}`}
                      title={`选择图片（自动压缩到最长边 ${MAX_IMAGE_SIDE}，单张不超过 20 MB，合计不超过 40 MB）`}
                      aria-label="选择图片"
                    >
                      <span aria-hidden="true">📎</span>
                      <span className="shijie-attach-label">图片</span>
                      <input
                        className="shijie-file-input"
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={sending || attachmentBusy}
                        onClick={pickerFallback.arm}
                        onChange={chooseImages}
                        aria-label="选择图片"
                      />
                    </label>
                    <label
                      className={`shijie-attach-btn${sending || attachmentBusy ? " is-disabled" : ""}`}
                      title="选择 PDF、DOCX、TXT 或 Markdown，提取文字后发送"
                      aria-label="选择文档"
                    >
                      <span aria-hidden="true">📄</span>
                      <span className="shijie-attach-label">文档</span>
                      <input
                        className="shijie-file-input"
                        type="file"
                        accept=".pdf,.docx,.txt,.md"
                        disabled={sending || attachmentBusy}
                        onChange={chooseDocument}
                        aria-label="选择文档"
                      />
                    </label>
                  </div>
                  <button
                    className="shijie-send"
                    type="submit"
                    disabled={
                      sending
                      || attachmentBusy
                      || (!input.trim() && images.length === 0 && !documentAttachment)
                    }
                  >
                    {sending ? "回复中" : "发送"}
                  </button>
                </div>
                <ImageImportDiagnostic report={imageDiagnostic} label="图片导入" />
                <span className="shijie-composer-hint">
                  Enter 发送 · Shift+Enter 换行
                </span>
              </form>
            </div>

            {previewImage && (
              <div
                className="shijie-image-lightbox"
                role="dialog"
                aria-modal="true"
                aria-label="图片大图"
                onClick={() => setPreviewImage(null)}
              >
                <button
                  type="button"
                  onClick={() => setPreviewImage(null)}
                  aria-label="关闭大图"
                >
                  ×
                </button>
                <img src={previewImage.url} alt={previewImage.name} />
              </div>
            )}
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}
