import React, { useEffect, useRef, useState } from 'react';

const dollars = value => `NT$\u00a0${Number(value).toLocaleString('zh-TW')}`;
const isAmount = value => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value));

export default function WithdrawalPaidDialog({ draft, setDraft, onClose, onSubmit, returnFocus }) {
  const ref = useRef(null);
  const [error, setError] = useState('');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const { w, date, reference, amount } = draft;
  const incomeTax = Number(w.income_tax ?? 0);
  const premium = Number(w.supplementary_premium ?? 0);
  const principal = Number(w.amount) - incomeTax - premium;

  useEffect(() => {
    const node = ref.current;
    const overflow = document.body.style.overflow;
    node.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      node.close();
      document.body.style.overflow = overflow;
      returnFocus?.focus();
    };
  }, []);

  function updateDraft(changes) {
    setError('');
    setDraft({ ...draft, ...changes });
  }

  function submit(event) {
    event.preventDefault();
    const bankDebit = Number(amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today || !reference.trim() || reference.trim().length > 120 ||
        !isAmount(amount) || bankDebit !== principal) {
      setError(`請核對匯款日期、交易序號與實際匯款金額。本筆應匯 ${dollars(principal)}。`);
      return;
    }
    onSubmit({
      transfer_date: date,
      reference: reference.trim(),
      bank_debit_amount: bankDebit,
    });
  }

  return (
    <dialog ref={ref} className="reward-withdrawal-dialog reward-view" aria-labelledby="reward-paid-title"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <h3 id="reward-paid-title">記錄匯款結果</h3>
      <p>{w.name || '已刪除會員'} · {w.id}</p>
      <p>請在銀行確認匯款成功後，依交易明細登記。</p>
      <p>提領金額 {dollars(w.amount)} − 預扣所得稅 {dollars(incomeTax)} − 二代健保 {dollars(premium)} ＝ 應匯金額 {dollars(principal)}</p>
      <form onSubmit={submit}>
        <label className="reward-field">實際匯款日期<input autoFocus type="date" required max={today} value={date}
          onChange={event => updateDraft({ date: event.target.value })} /></label>
        <label className="reward-field">銀行交易序號<input required maxLength={120} value={reference}
          onChange={event => updateDraft({ reference: event.target.value })} /></label>
        <label className="reward-field">實際匯款金額<input required type="number" min="1" step="1" value={amount}
          onChange={event => updateDraft({ amount: event.target.value })} /></label>
        {error && <p role="alert" className="reward-message">{error}</p>}
        <div className="reward-actions">
          <button type="button" className="reward-button" onClick={onClose}>返回（保留填寫內容）</button>
          <button type="submit" className="reward-button reward-button--primary">確認記錄已匯款</button>
        </div>
      </form>
    </dialog>
  );
}
