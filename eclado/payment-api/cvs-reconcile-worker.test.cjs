const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCvsReconcileWorker } = require('./cvs-reconcile-worker.cjs');

test('CVS reconciliation worker runs automatically, reports an outage once, then recovers', async () => {
  const controller = new AbortController();
  const logs = [];
  const replies = [new Error('private diagnostic'), new Error('private diagnostic'), 'lease'];
  const { start } = createCvsReconcileWorker({
    rpc: async name => {
      if (name === 'cvs_claim_reconcile') {
        const current = replies.shift();
        if (current instanceof Error) throw current;
        return current;
      }
      if (name === 'cvs_bank_pending') return ['provider'];
      if (name === 'cvs_finish_reconcile') return { resolved: true };
      throw new Error('unexpected request');
    },
    queryAttempt: async () => true,
    logger: {
      error: message => logs.push(message),
      info: message => {
        logs.push(message);
        if (message.endsWith('available again')) controller.abort();
      },
    },
  });
  const keepAlive = setTimeout(() => controller.abort(), 1000);
  try {
    await start({ intervalMs: 5, signal: controller.signal });
    assert.deepEqual(logs, [
      '[cvs reconciliation] alert: reconciliation monitor unavailable',
      '[cvs reconciliation] alert resolved after a successful bank check',
      '[cvs reconciliation] monitor available again',
    ]);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('banks failures are counted, queued-but-skipped attempts do not look like successful checks', async () => {
  const logs = [];
  const { run } = createCvsReconcileWorker({
    rpc: async (name, args) => {
      if (name === 'cvs_claim_reconcile') return 'lease';
      if (name === 'cvs_bank_pending') return ['ignored', 'verified', 'failed'];
      assert.equal(name, 'cvs_finish_reconcile');
      assert.deepEqual(args, { p_lease: 'lease', p_checked: 2, p_errors: 1 });
      return { opened: true };
    },
    queryAttempt: async provider => {
      if (provider === 'failed') throw new Error('private diagnostic');
      return provider === 'verified';
    },
    logger: { error: message => logs.push(message) },
  });
  assert.deepEqual(await run(), { checked: 2, errors: 1, unavailable: false });
  assert.deepEqual(logs, ['[cvs reconciliation] alert: three consecutive failed runs']);
});
