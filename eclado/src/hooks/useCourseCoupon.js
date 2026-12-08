import { useEffect, useRef, useState } from 'react';

export default function useCourseCoupon({ enabled, baseTotal, scopeKey, requestQuote }) {
  const [input, setInput] = useState('');
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const version = useRef(0);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  useEffect(() => {
    version.current++;
    setSaved(null); setError(''); setLoading(false);
    return () => { version.current++; };
  }, [scopeKey, baseTotal]);
  const active = enabled && baseTotal > 0;
  const quote = active && saved?.scopeKey === scopeKey && saved?.baseTotal === baseTotal ? saved.quote : null;
  const code = quote?.coupon?.code || '';
  function clear() { version.current++; setInput(''); setSaved(null); setError(''); setLoading(false); }
  function change(value) { version.current++; setInput(value); setSaved(null); setError(''); setLoading(false); }
  async function apply() {
    const value = input.trim().toUpperCase();
    if (!value) { clear(); return; }
    const request = ++version.current, scope = scopeKey;
    setLoading(true); setError(''); setSaved(null);
    try {
      const result = await requestQuote(value);
      if (request !== version.current || scope !== currentScope.current) return;
      if (!result?.coupon || !Number.isInteger(result.total_twd) || result.total_twd < 0 || result.original_twd !== baseTotal) {
        throw new Error('課程金額已更新，請重新套用優惠碼。');
      }
      setInput(result.coupon.code); setSaved({ scopeKey, baseTotal, quote: result });
    } catch (failure) {
      if (request === version.current) setError(failure.message || '優惠碼目前無法使用。');
    } finally { if (request === version.current) setLoading(false); }
  }
  return { active, input, change, apply, clear, quote, code, error, loading,
    total: quote?.total_twd ?? baseTotal,
    hasUnapplied: active && Boolean(input.trim()) && !code };
}
