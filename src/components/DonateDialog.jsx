import React, { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import "./DonateDialog.css";

export default function DonateDialog({ open, onClose }) {
  const titleId = useId();
  const [qrMissing, setQrMissing] = useState(false);

  useEffect(() => {
    if (!open) {
      setQrMissing(false);
      return undefined;
    }

    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };

    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, open]);

  if (!open) return null;

  return createPortal(
    <div className="donate-mask" onClick={onClose}>
      <section
        className="donate-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="donate-sheet-header">
          <h2 id={titleId}>支持我们</h2>
          <button
            type="button"
            className="donate-sheet-close"
            aria-label="关闭"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="donate-sheet-scroll">
          <div className="donate-copy">
            <p>我们想做的事很简单：让每个学生都能用得起真正好用的数学题库，不管他在哪个学校、家里条件怎么样。</p>
            <p>题库不是一次做完就完事——题目要更新、答案要校对、错误要及时修，服务器和存储也要钱。这些成本我们自己扛了一部分，但撑不了太久。</p>
            <p>如果你觉得它帮到了你，可以自愿支持 9.9 元一学期。这笔钱只用于题库更新与维护，不做别的用途。</p>
            <p>不捐完全不影响你使用任何功能。捐不捐，题都在这里。</p>
          </div>

          <p className="donate-amount-note">建议金额 9.9 元 / 学期（自愿，不设上限也不设下限）</p>

          {qrMissing ? (
            <div className="donate-qr-placeholder" aria-label="收款码">
              收款码
            </div>
          ) : (
            <div className="donate-qr-frame">
              <img
                src="/donate-qr.png"
                alt="微信收款码"
                className="donate-qr"
                onError={() => setQrMissing(true)}
              />
            </div>
          )}

          <p className="donate-qr-note">微信扫码，备注你的昵称</p>

          <p className="donate-reminder">付款请备注你的昵称，方便我们记录。已捐的同学可以随时通过反馈邮箱要求退款。</p>
        </div>

        <footer className="donate-sheet-footer">
          <button type="button" className="donate-close-button" onClick={onClose}>
            关闭
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
