function formatRenewalPeriod(period) {
  const start = period?.period_start;
  const endExclusive = period?.period_end_exclusive;
  if (!start || !endExclusive) return '';
  const end = new Date(endExclusive + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() - 1);
  return `${start.replaceAll('-', '/')}－${end.toISOString().slice(0, 10).replaceAll('-', '/')}`;
}

module.exports = { formatRenewalPeriod };
