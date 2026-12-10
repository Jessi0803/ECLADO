import React, { useEffect, useRef, useState } from 'react';

const dollars = value => `NT$ ${Number(value).toLocaleString('zh-TW')}`;
const isAmount = value => /^[0-9]+$/.test(value) && Number.isSafeInteger(Number(value));

export default function WithdrawalPaidDialog({ draft, setDraft, onClose, onSubmit, returnFocus }) {
  const ref = useRef(null);
  const [error, setError] = useState('');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const { w, date, reference, amount, bankFee, received, legacyFeeWithheld } = draft;
  const incomeTax = Number(w.income_tax ?? 0);
  const premium = Number(w.supplementary_premium ?? 0);
  const principal = Number(w.amount) - incomeTax - premium;
  const expectedDebit = legacyFeeWithheld ? Number(w.net_amount) : principal;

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
    const debit = Number(amount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today || !reference.trim() || reference.trim().length > 120 ||
        !isAmount(amount) || debit !== expectedDebit) {
      setError(`請核對匯款日期、交易序號與公司實際扣帳金額。本筆應扣帳 ${dollars(expectedDebit)}。`);
      return;
    }
    const fee = bankFee === '' ? null : Number(bankFee);
    const actualReceived = received === '' ? null : Number(received);
    if ((fee !== null && (!isAmount(bankFee) || fee >= debit)) ||
        (actualReceived !== null && (!isAmount(received) || actualReceived < 1 || actualReceived > debit)) ||
        (fee !== null && actualReceived !== null && fee + actualReceived !== debit)) {
      setError('請核對銀行內扣手續費與老師實收金額。兩項合計須等於公司實際扣帳金額。');
      return;
    }
    onSubmit({
      transfer_date: date,
      reference: reference.trim(),
      bank_debit_amount: debit,
      bank_fee_amount: fee,
      received_amount: actualReceived,
      ...(legacyFeeWithheld && { legacy_fee_withheld: true }),
    });
  }

  return (
    <dialog ref={ref} className="reward-withdrawal-dialog reward-view" aria-labelledby="reward-paid-title"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <h3 id="reward-paid-title">記錄匯款結果</h3>
      <p>{w.name || '已刪除會員'} · {w.id}</p>
      <p>請在銀行確認匯款成功後，依交易明細登記。</p>
      <p>申請總額 {dollars(w.amount)} − 預扣所得稅 {dollars(incomeTax)} − 二代健保 {dollars(premium)} ＝ 匯款本金 {dollars(principal)}。</p>
      <form onSubmit={submit}>
        <label className="reward-field">實際匯款日期<input autoFocus type="date" required max={today} value={date}
          onChange={event => updateDraft({ date: event.target.value })} /></label>
        <label className="reward-field">銀行交易序號<input required maxLength={120} value={reference}
          onChange={event => updateDraft({ reference: event.target.value })} /></label>
        <label className="reward-field">公司實際扣帳金額<input required type="number" min="1" step="1" value={amount}
          onChange={event => updateDraft({ amount: event.target.value })} /></label>
        <details>
          <summary className="reward-note">銀行手續費與老師實收（選填）</summary>
          <p className="reward-note">有銀行明細時，填寫其中一項即可。銀行確認免收時，手續費填 0 元。</p>
          <label className="reward-field">銀行內扣手續費<input type="number" min="0" step="1" value={bankFee}
            onChange={event => updateDraft({ bankFee: event.target.value })} /></label>
          <label className="reward-field">老師實收金額<input type="number" min="1" step="1" value={received}
            onChange={event => updateDraft({ received: event.target.value })} /></label>
        </details>
        {Number(w.fee) > 0 && (
          <label className="reward-note">
            <input type="checkbox" checked={legacyFeeWithheld}
              onChange={event => updateDraft({ legacyFeeWithheld: event.target.checked })} />{' '}
            已按舊制從匯款本金扣除 {dollars(w.fee)}，公司實際扣帳 {dollars(w.net_amount)}
          </label>
        )}
        {error && <p role="alert" className="reward-message">{error}</p>}
        <div className="reward-actions">
          <button type="button" className="reward-button" onClick={onClose}>返回（保留填寫內容）</button>
          <button type="submit" className="reward-button reward-button--primary">確認記錄已匯款</button>
        </div>
      </form>
    </dialog>
  );
}
