import React, { useEffect, useState } from 'react';
import { cvsApi, submitEcpayTestForm } from '../../services/cvsPickup.js';
import './CvsStorePicker.css';

export default function CvsStorePicker({ selection, onChange, member, carrier = '7eleven' }) {
  const label = carrier === 'family' ? '全家' : '7-ELEVEN';
  const store = selection?.store;
  const [pending, setPending] = useState(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let timer;
    async function check() {
      try {
        const result = await cvsApi('cvs-pickup/result', { token: pending.token }, { member, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result?.store) {
          onChange({ ...result, token: pending.token });
          setPending(null);
          return;
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure.status === 404) {
          setError(failure.message);
          setPending(null);
          return;
        }
      }
      timer = window.setTimeout(check, document.hidden ? 2500 : 1800);
    }
    void check();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pending, member, onChange]);

  async function prepareMap() {
    const mapWindow = window.open('about:blank', '_blank');
    if (!mapWindow) {
      setError('瀏覽器封鎖了電子地圖。請允許開啟新分頁後再試。');
      return;
    }
    mapWindow.opener = null;
    mapWindow.document.title = label + ' 電子地圖';
    mapWindow.document.body.textContent = '正在開啟 ' + label + ' 電子地圖…';
    setStarting(true);
    setError('');
    setPending(null);
    try {
      const device = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ? 'mobile' : 'desktop';
      const result = await cvsApi('cvs-pickup/start', { carrier, device }, { member });
      if (mapWindow.closed) return;
      if (result.postMap) submitEcpayTestForm(mapWindow, result.postMap);
      else mapWindow.location.replace(result.map);
      setPending({ token: result.token });
    } catch (failure) {
      mapWindow.close();
      setError(failure.message);
    } finally {
      setStarting(false);
    }
  }

  return <section aria-label={label + ' 取貨門市'}>
    <p className="payment-method-description">超商取貨運費以單箱 NT$60 計算。若商品因體積或重量限制需分箱寄送，每增加一箱將另收 NT$60 運費，出貨前將另行通知補繳。</p>
    <p className="payment-method-description">符合免運資格時，首箱免運。</p>
    <div className={store ? 'cvs-store-picker cvs-store-picker--selected' : 'cvs-store-picker'}>
      <div className={store ? 'cvs-store-details' : undefined} role="status">
        {store && <>
          <p className="payment-method-heading cvs-store-label">已選取貨門市</p>
          <p className="cvs-store-name">{store.name} <span className="cvs-store-code">（{store.code}）</span></p>
          <p className="payment-method-description cvs-store-address">{store.address}</p>
        </>}
      </div>
      <button type="button" className={store ? 'payment-method-option cvs-store-change' : 'payment-method-option'} onClick={prepareMap} disabled={starting}>
        <span className="payment-method-name">{starting ? '正在開啟電子地圖…' : store ? '重選門市' : pending ? '重新選擇取貨門市' : '選擇取貨門市'}</span>
      </button>
    </div>
    <div role="status" aria-live="polite">
      {pending && <p className="payment-method-description">選完門市後，請回到這個分頁。</p>}
      {error && <p className="payment-method-description">{error}</p>}
    </div>
  </section>;
}
