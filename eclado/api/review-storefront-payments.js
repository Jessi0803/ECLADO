module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error:'Method not allowed' });
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error:'Unauthorized' });
  }
  const origin = process.env.STOREFRONT_REVIEW_PAYMENT_ORIGIN;
  const key = process.env.ORDER_CLEANUP_KEY;
  if (!origin || !key) return res.status(200).json({ skipped:true });
  try {
    const response = await fetch(new URL('/api/orders/review-payment-followups', origin), {
      method:'POST', headers:{ 'X-Cleanup-Key':key }, signal:AbortSignal.timeout(55000), redirect:'error',
    });
    if (!response.ok) throw new Error(`Followup HTTP ${response.status}`);
    return res.json(await response.json());
  } catch (error) {
    console.error('[storefront payment review cron]', error.name);
    return res.status(502).json({ error:'Payment followup service unavailable' });
  }
};
