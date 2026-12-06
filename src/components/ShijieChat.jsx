import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import Markdown from "./Markdown";
import AiModeSwitches from "./AiModeSwitches";
import { extractDocument } from "../lib/documentText";
import { showToast } from "../lib/feedback";
import { chatWithAssistant } from "../lib/llm";
import {
  getAiThinking,
  getAiWeb,
  getLlm,
  setAiThinking,
  setAiWeb,
} from "../lib/store";

const AGENT_NAME = "拾阶";
const WELCOME = "嗨，我是拾阶。今天想随便聊聊，还是遇到哪道高数题了？";
const MAX_IMAGES = 4;
const MAX_IMAGE_SIDE = 1280;
const SUGGESTIONS = [
  "今天有点累，陪我聊两句",
  "帮我想想这道题从哪下手",
  "我这个专业以后能干什么",
];

function imageDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败，请重新选择"));
    reader.readAsDataURL(file);
  });
}

function imageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("这张图片暂时无法识别，请换一张"));
    image.src = src;
  });
}

async function compressImage(file) {
  if (!String(file.type || "").startsWith("image/")) {
    throw new Error("请选择图片文件");
  }
  const source = await imageDataUrl(file);
  const image = await imageElement(source);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) throw new Error("图片尺寸无法识别，请换一张");
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器无法压缩这张图片");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, targetWidth, targetHeight);
  context.drawImage(image, 0, 0, targetWidth, targetHeight);
  let url = canvas.toDataURL("image/jpeg", 0.86);
  if (url.length > 3 * 1024 * 1024) {
    url = canvas.toDataURL("image/jpeg", 0.72);
  }
  return {
    url,
    name: file.name || "图片",
    width: targetWidth,
    height: targetHeight,
  };
}

function requestMessages(messages) {
  return messages.map((message) => {
    const documentText = message.document
      ? `\n\n【附件文档：${message.document.name}${message.document.truncated ? "（已截断到 2 万字）" : ""}。以下是从文件中提取的正文，请直接基于正文回答】\n${message.document.text}`
      : "";
    return {
      role: message.role,
      content: `${message.content || ""}${documentText}`,
      ...(message.images?.length ? { images: message.images } : {}),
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
              <button
                key={`${image.name}-${index}`}
                type="button"
                className="shijie-image-thumb"
                onClick={() => onPreview(image)}
                aria-label={`查看大图：${image.name}`}
              >
                <img src={image.url} alt={image.name} />
              </button>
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
        {message.role === "assistant"
          ? <Markdown text={message.content} />
          : message.content && <span className="shijie-user-text">{message.content}</span>}
      </div>
    </div>
  );
}

export default function ShijieChat() {
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [images, setImages] = useState([]);
  const [documentAttachment, setDocumentAttachment] = useState(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [previewImage, setPreviewImage] = useState(null);
  const [web, setWeb] = useState(() => getAiWeb());
  const [thinking, setThinking] = useState(() => getAiThinking());
  const inputRef = useRef(null);
  const messagesRef = useRef(null);
  const imageInputRef = useRef(null);
  const documentInputRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const previousBodyOverflow = document.body.style.overflow;
    const previousRootOverflow = document.documentElement.style.overflow;
    document.documentElement.classList.add("shijie-chat-open");
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    const onKey = (event) => {
      if (event.key === "Escape") {
        if (previewImage) setPreviewImage(null);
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
  }, [open, previewImage]);

  useEffect(() => {
    if (!open) return undefined;
    const frame = window.requestAnimationFrame(() => {
      if (messagesRef.current) {
        messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, messages, sending, error]);

  const clearChat = () => {
    if (sending) return;
    setMessages([]);
    setInput("");
    setError("");
    setImages([]);
    setDocumentAttachment(null);
    setPreviewImage(null);
    inputRef.current?.focus();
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

  const chooseImages = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length || attachmentBusy) return;
    if (images.length + files.length > MAX_IMAGES) {
      setError(`一次最多发送 ${MAX_IMAGES} 张图片`);
      return;
    }
    setAttachmentBusy(true);
    setError("");
    try {
      const compressed = [];
      for (const file of files) compressed.push(await compressImage(file));
      setImages((current) => [...current, ...compressed].slice(0, MAX_IMAGES));
    } catch (cause) {
      setError(cause?.message || "图片处理失败，请换一张试试");
    } finally {
      setAttachmentBusy(false);
      inputRef.current?.focus();
    }
  };

  const chooseDocument = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || attachmentBusy) return;
    setAttachmentBusy(true);
    setError("");
    try {
      setDocumentAttachment(await extractDocument(file));
    } catch (cause) {
      setError(`文档读取失败：${cause?.message || "请换一份试试"}`);
    } finally {
      setAttachmentBusy(false);
      inputRef.current?.focus();
    }
  };

  const send = async (rawText = input) => {
    const text = String(rawText || "").trim();
    if ((!text && images.length === 0 && !documentAttachment) || sending || attachmentBusy) return;

    if (!String(getLlm()?.key || "").trim()) {
      setError(`还没填 AI Key。去设置页填一下，就能和${AGENT_NAME}聊天了。`);
      return;
    }

    const fallbackText = documentAttachment
      ? (images.length ? "请看看我发的图片，再读一下这份文档。" : "请读一下这份文档。")
      : "请看看这张图片。";
    const next = [
      ...messages,
      {
        role: "user",
        content: text || fallbackText,
        images,
        document: documentAttachment,
      },
    ].slice(-40);
    setMessages(next);
    setInput("");
    setImages([]);
    setDocumentAttachment(null);
    setError("");
    setSending(true);
    try {
      const reply = await chatWithAssistant(
        requestMessages(next),
        { web, thinking },
      );
      setMessages((current) => [...current, { role: "assistant", content: reply }].slice(-40));
    } catch (cause) {
      const message = cause?.message || "暂时没连上，请稍后再试";
      setError(message);
      if (thinking) showToast(`深度思考请求失败：${message}`, 4200);
    } finally {
      setSending(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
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
        onClick={() => {
          setError("");
          setOpen(true);
        }}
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
                <div className="shijie-brand">
                  <span className="shijie-avatar" aria-hidden="true">✦</span>
                  <div>
                    <h2 id="shijie-title">{AGENT_NAME}</h2>
                    <p><span aria-hidden="true" />在线 · 随便聊，也能问数学</p>
                  </div>
                </div>
                <div className="shijie-header-actions">
                  <button
                    type="button"
                    onClick={clearChat}
                    disabled={sending || (!messages.length && !images.length && !documentAttachment)}
                  >
                    清空
                  </button>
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

              <div className="shijie-context">
                <span className="shijie-context-note">对话只保存在当前页面，不写入账号</span>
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
                          inputRef.current?.focus();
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
                <input
                  ref={imageInputRef}
                  className="shijie-file-input"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  onChange={chooseImages}
                  aria-label="选择图片"
                />
                <input
                  ref={documentInputRef}
                  className="shijie-file-input"
                  type="file"
                  accept=".pdf,.docx,.txt,.md"
                  onChange={chooseDocument}
                  aria-label="选择文档"
                />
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
                        正在读取附件…
                      </span>
                    )}
                  </div>
                )}
                <div className="shijie-composer-row">
                  <div className="shijie-attach-actions">
                    <button
                      type="button"
                      onClick={() => imageInputRef.current?.click()}
                      disabled={sending || attachmentBusy || images.length >= MAX_IMAGES}
                      title={`选择图片（最多 ${MAX_IMAGES} 张，自动压缩到最长边 1280）`}
                      aria-label="选择图片"
                    >
                      <span aria-hidden="true">📎</span>
                      <span className="shijie-attach-label">图片</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => documentInputRef.current?.click()}
                      disabled={sending || attachmentBusy}
                      title="选择 PDF、DOCX、TXT 或 Markdown，提取文字后发送"
                      aria-label="选择文档"
                    >
                      <span aria-hidden="true">📄</span>
                      <span className="shijie-attach-label">文档</span>
                    </button>
                  </div>
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={input}
                    maxLength={4000}
                    placeholder="想聊点什么？也可以发一道数学题"
                    onChange={(event) => setInput(event.target.value)}
                    onKeyDown={onKeyDown}
                    aria-label="聊天内容"
                  />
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
                <span className="shijie-composer-hint">
                  Enter 发送 · Shift + Enter 换行 · 图片只在本页内存中处理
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
