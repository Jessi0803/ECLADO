const { setTimeout: pause } = require('node:timers/promises');

function createCvsReconcileWorker({ rpc, queryAttempt, logger = console }) {
  async function run() {
    const lease = await rpc('cvs_claim_reconcile', {});
    if (!lease) return { checked: 0, errors: 0, skipped: true };

    let checked = 0;
    let errors = 0;
    let unavailable = false;
    try {
      const pending = await rpc('cvs_bank_pending', {});
      if (!Array.isArray(pending) || pending.length > 30) throw new Error('Invalid CVS reconciliation queue');
      const results = await Promise.allSettled(pending.map(queryAttempt));
      checked = results.filter(result => result.status === 'rejected' || result.value).length;
      errors = results.filter(result => result.status === 'rejected').length;
    } catch {
      unavailable = true;
      errors = 1;
    }

    const state = await rpc('cvs_finish_reconcile', { p_lease: lease, p_checked: checked, p_errors: errors });
    if (!state) throw new Error('CVS reconciliation lease lost');
    if (state.opened) logger.error('[cvs reconciliation] alert: three consecutive failed runs');
    if (state.resolved) logger.info('[cvs reconciliation] alert resolved after a successful bank check');
    return { checked, errors, unavailable };
  }

  async function start({ signal, intervalMs = 60_000 } = {}) {
    let monitorUnavailable = false;
    while (!signal?.aborted) {
      try {
        await run();
        if (monitorUnavailable) logger.info('[cvs reconciliation] monitor available again');
        monitorUnavailable = false;
      } catch {
        if (!monitorUnavailable) logger.error('[cvs reconciliation] alert: reconciliation monitor unavailable');
        monitorUnavailable = true;
      }
      try {
        await pause(intervalMs, undefined, { signal, ref: false });
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
      }
    }
  }

  return { run, start };
}

module.exports = { createCvsReconcileWorker };
