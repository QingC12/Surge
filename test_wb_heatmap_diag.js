const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, 'wb_heatmap_diag.js'), 'utf8');
const secretToken = 'PRIVATE_ACCESS_TOKEN_SHOULD_NEVER_APPEAR';
const secretUid = 'PRIVATE_UID_SHOULD_NEVER_APPEAR';
const secretAlias = 'PRIVATE_ALIAS_SHOULD_NEVER_APPEAR';
const secretText = 'PRIVATE_RAW_RESPONSE_SHOULD_NEVER_APPEAR';
const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
const accountStore = JSON.stringify([
  { uid: secretUid, alias: secretAlias, accessToken: secretToken },
  { uid: secretUid + '2', alias: secretAlias + '2', accessToken: secretToken + '2' }
]);
const calls = [], logs = [], notifications = [];
let writes = 0, doneResolve;
const done = new Promise(resolve => { doneResolve = resolve; });
const context = {
  Date, JSON, Number, String, Object, Array, Promise, RegExp, Error,
  console: { log: value => logs.push(String(value)) },
  $persistentStore: {
    read: key => key === 'wbm.accounts.v1' ? accountStore : null,
    write: () => { writes++; return true; }
  },
  $httpClient: {
    get: (options, callback) => {
      calls.push({ method: 'GET', url: options.url, headers: options.headers });
      const index = calls.length - 1;
      const payload = index === 0 ? { code: 0, data: {
        today: { date: today, is_active: false, score: 0, status_text: secretText, [secretAlias]: secretText },
        cells: [{ date: today, score: 0, owner: secretText, [secretAlias]: secretText }],
        private_value: secretText,
        [secretAlias]: secretText
      } } : { code: 0, data: {
        today: { date: today, is_active: 1, score: 1 },
        cells: [{ date: today, score: 1 }]
      } };
      callback(null, { status: 200 }, JSON.stringify(payload));
    }
  },
  $notification: { post: (title, subtitle, body) => notifications.push([title, subtitle, body]) },
  $done: () => doneResolve()
};
vm.createContext(context);
vm.runInContext(source, context);

(async () => {
  await done;
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0].method, 'GET');
  assert.strictEqual(calls[0].url, 'https://www.workbuddy.cn/activity/growth/heatmap');
  assert.strictEqual(writes, 0, 'diagnostic never writes persistentStore');
  assert(logs[0].includes('today.is_active=false'));
  assert(logs[0].includes('today.score=0'));
  assert(logs[0].includes('cells=array(1)'));
  assert(logs[0].includes('today_cell_count=1 today_cell_score=0'));
  assert(logs[0].includes('other_fields='));
  assert(logs[0].includes('today.is_active=1'));
  assert(logs[0].includes('today.score=1'));
  for (const secret of [secretToken, secretUid, secretAlias, secretText]) {
    assert(!logs.join('\n').includes(secret), 'log must not contain secrets or raw response values');
    assert(!JSON.stringify(notifications).includes(secret), 'notification must not contain secrets or raw response values');
  }
  assert(!logs.join('\n').includes('POST'));
  console.log('PASS: GET-only, reports data.today.is_active and cells schema, no writes, no token/UID/alias/raw payload output.');
})().catch(error => { console.error(error.stack || error); process.exit(1); });
