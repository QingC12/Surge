const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const source = fs.readFileSync('/var/minis/workspace/workbuddy-ios-multi/wb_multi.js', 'utf8');
const dataStore = new Map();
const calls = [];
let checkedIn = true;
let checkinResult = { status: 200, body: { code: 0, data: { credit: 100 } } };
const fakeDate = new Date();
function jwt(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return 'eyJhbGciOiJub25lIn0.' + b + '.signature';
}
const initialAT = jwt({ sub: 'uid-123456', typ: 'Bearer', exp: 2000000000, preferred_username: 'private-phone' });
const initialRT = jwt({ sub: 'uid-123456', typ: 'Offline', exp: 2000000000, preferred_username: 'private-phone' });
const nextAT = jwt({ sub: 'uid-123456', typ: 'Bearer', exp: 2000000000 });
const nextRT = jwt({ sub: 'uid-123456', typ: 'Offline', exp: 2000000000 });
function body(value) { return typeof value === 'string' ? value : JSON.stringify(value); }
function request(method, options, callback) {
  calls.push({ method, url: options.url });
  const url = options.url;
  let response = { status: 200, body: { code: 0, data: {} } };
  if (url.includes('/token/refresh')) response.body = { code: 0, data: { accessToken: nextAT, refreshToken: nextRT } };
  else if (url.endsWith('/checkin-activity-status')) response.body = { code: 0, data: { today_checked_in: checkedIn, streak_days: 3 } };
  else if (url.endsWith('/daily-checkin')) response = checkinResult;
  else if (url.endsWith('/growth/heatmap')) {
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    response.body = { code: 0, data: { today, cells: [{ date: today, score: 0 }] } };
  } else if (url.endsWith('/webchat/conversations')) response.body = { code: 0, data: { conversationId: 'c-test' } };
  else if (url.endsWith('/chat/completions')) response.body = 'data: {"id":"cmb-test","choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n';
  else if (url.endsWith('/growth/streak')) response.body = { code: 0, data: { streak: { days: 3 }, redemption_status: {} } };
  callback(null, { status: response.status, headers: {} }, body(response.body));
}
const context = {
  console: { log() {} }, Date, Math, JSON, Number, String, Object, Array, RegExp, Error, Promise,
  Buffer,
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  setTimeout: fn => { fn(); return 1; },
  $persistentStore: {
    read: key => dataStore.has(key) ? dataStore.get(key) : null,
    write: (value, key) => { if (value === null) dataStore.delete(key); else dataStore.set(key, value); return true; }
  },
  $httpClient: {
    get: (o, cb) => request('GET', o, cb),
    post: (o, cb) => request('POST', o, cb)
  },
  $notification: { post() {} },
  $script: { type: 'generic' }, $argument: '', $trigger: 'editor', $done() {}
};
vm.createContext(context);
vm.runInContext(source, context);

(async () => {
  assert.strictEqual(context.jwtClaims(initialAT).sub, 'uid-123456');
  const pair = context.findTokens({ data: { accessToken: initialAT, refreshToken: initialRT } });
  assert.strictEqual(pair.accessToken, initialAT);
  assert.strictEqual(pair.refreshToken, initialRT);
  assert.strictEqual(context.authUrlAllowed('https://login.workbuddy.cn/oauth/callback'), true);
  assert.strictEqual(context.authUrlAllowed('https://example.net/token'), false);
  assert.match(context.requestId(), /^[0-9a-f]{32}$/);
  const sse = context.parseSse('data: {"id":"cmb-ok","choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n');
  assert.strictEqual(sse.done, true);
  assert.strictEqual(sse.messageId, 'cmb-ok');
  assert.strictEqual(context.heatmapScore({ data: { today: context.beijingDate(), cells: [{ date: context.beijingDate(), score: '2' }] } }), 2);

  dataStore.set('wbm.accounts.v1', JSON.stringify([{ uid: 'uid-123456', alias: 'alpha', accessToken: initialAT, refreshToken: initialRT }]));
  const summary1 = await context.runAll();
  let saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.refreshToken, nextRT, 'rotated RT is persisted');
  assert.strictEqual(saved.activityAttemptDate, context.beijingDate(), 'daily activity attempt is saved');
  assert.strictEqual((summary1.match(/今日已签到/g) || []).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/chat/completions')).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/conversations/c-test/stop')).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/conversations/c-test/delete')).length, 0);
  assert.strictEqual(calls.some(x => /redeem|lottery|blindbox|makeup/.test(x.url)), false, 'no redemption or lottery endpoints');
  assert.strictEqual(dataStore.has('wbm.runlock.v1'), false, 'lock cleared');

  await context.runAll();
  assert.strictEqual(calls.filter(x => x.url.endsWith('/chat/completions')).length, 1, 'second daily run does not send another chat');
  assert.strictEqual(calls.filter(x => x.url.endsWith('/daily-checkin')).length, 0, 'already checked-in account is idempotent');

  checkedIn = false;
  checkinResult = { status: 200, body: { code: 10001, msg: '请稍后重试' } };
  let transientFailure = false;
  try { await context.doCheckin({ uid: 'uid-123456', accessToken: nextAT }, { active: true }); }
  catch (e) { transientFailure = /签到失败/.test(e.message); }
  assert.strictEqual(transientFailure, true, 'transient code 10001 is not misreported as already checked in');
  console.log('PASS: JWT classification, allowlist, SSE parsing, heatmap, token rotation, idempotency, cleanup, read-only rewards, transient check-in error.');
})().catch(e => { console.error(e.stack || e); process.exit(1); });
