import React from 'react';
import './LineBindingPrompt.css';

export function LineBindingMessage({ binding }) {
  if (!binding?.message) return null;
  if (binding.lineInUse) {
    return (
      <div className="line-binding-conflict">
        <div className="line-binding-conflict-copy" role="alert">
          <p className="line-binding-conflict-title">{binding.message}</p>
          <p>請使用原先綁定的會員帳號。若找不到原帳號，可聯繫客服協助確認。</p>
        </div>
        <a href="/contact">聯繫客服</a>
      </div>
    );
  }
  if (binding.accountDetailsHref) {
    return (
      <div className="line-binding-message" role="alert">
        <div>{binding.message}</div>
        <a href={binding.accountDetailsHref}>查看會員資料</a>
      </div>
    );
  }
  return <p className="line-binding-message" role={binding.error ? 'alert' : 'status'}>{binding.message}</p>;
}

export default function LineBindingPrompt({ binding, notification, returnPath, compact }) {
  if (!binding?.enabled || (binding.bound && !binding.message)) return null;
  if (binding.lineInUse) return <LineBindingMessage binding={binding} />;
  return (
    <section className={compact ? 'line-binding-prompt line-binding-prompt-compact' : 'line-binding-prompt'} aria-label="LINE 綁定">
      {!binding.bound && (
        <>
          <div className="line-binding-prompt-copy">
            <p className="line-binding-prompt-title">{notification ? `用 LINE 接收${notification}` : '下次用 LINE 快速登入'}</p>
            {notification && <p className="line-binding-prompt-description">綁定會員帳號並加入 ECLADO 官方好友。</p>}
          </div>
          <button type="button" className="line-binding-prompt-button" disabled={binding.busy} onClick={() => binding.start(returnPath)}>
            {binding.busy ? '處理中…' : '綁定 LINE'}
          </button>
        </>
      )}
      <LineBindingMessage binding={binding} />
    </section>
  );
}
