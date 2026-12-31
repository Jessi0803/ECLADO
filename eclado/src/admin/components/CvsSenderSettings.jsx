import React, { useEffect, useState } from 'react';
import { readCvsSenderSettings, saveCvsSenderSettings } from '../../services/cvsPickup.js';

const inputStyle = {
  display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 6, padding: 10,
  border: '1px solid var(--border)', background: 'var(--white)', font: 'inherit',
};

export default function CvsSenderSettings() {
  const [settings, setSettings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    readCvsSenderSettings().then(result => {
      if (active) setSettings(result);
    }).catch(() => {
      if (active) setError('無法載入超商物流設定，請重新整理。');
    });
    return () => { active = false; };
  }, []);

  async function save(event) {
    event.preventDefault();
    if (!settings || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setSettings(await saveCvsSenderSettings(settings));
      setMessage('超商物流設定已儲存。');
    } catch (failure) {
      setError(failure.message || '無法儲存超商物流設定，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }

  function update(field, value) {
    setSettings(previous => ({ ...previous, [field]: value }));
    setMessage('');
    setError('');
  }

  return (
    <form onSubmit={save} aria-label="超商物流設定" style={{ maxWidth: 720, padding: 24, marginBottom: 24, background: 'var(--white)', border: '1px solid var(--border)' }}>
      <h2 style={{ fontSize: 18, marginBottom: 18 }}>超商物流設定</h2>
      <p style={{ fontSize: 12, color: 'var(--mid)', lineHeight: 1.8, marginBottom: 18 }}>新建 7‑ELEVEN 或全家物流單時會帶入這組寄件資料。正式寄件時，請填能憑證件領取退件的人員姓名。</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 16 }}>
        <label style={{ display: 'block', fontSize: 13 }}>
          預設寄件人姓名
          <input value={settings?.name ?? ''} onChange={event => update('name', event.target.value)}
            disabled={!settings || busy} required maxLength={10} style={inputStyle} />
        </label>
        <label style={{ display: 'block', fontSize: 13 }}>
          預設寄件人手機
          <input type="tel" value={settings?.phone ?? ''} onChange={event => update('phone', event.target.value)}
            disabled={!settings || busy} required pattern="09[0-9]{8}" maxLength={10} style={inputStyle} />
        </label>
      </div>
      {error && <p role="alert" style={{ color: 'var(--red)', fontSize: 13, marginTop: 16 }}>{error}</p>}
      {message && <p role="status" style={{ color: 'var(--green)', fontSize: 13, marginTop: 16 }}>{message}</p>}
      <button type="submit" disabled={!settings || busy} style={{ marginTop: 18, padding: '10px 20px', background: 'var(--dark)', color: '#fff', border: 0 }}>
        {busy ? '儲存中…' : '儲存超商物流設定'}
      </button>
    </form>
  );
}
