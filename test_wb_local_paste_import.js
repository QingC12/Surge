'use strict';
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, 'wb_local_paste_import.js'), 'utf8');
const K = 'wbm.accounts.v1', L = 'wbm.runlock.v1';
const now = Math.floor(Date.now() / 1000);
function jwt(sub, typ, extra = {}) {
  return 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ sub, typ, iat: now - 100, exp: now + 3600, iss: 'https://www.workbuddy.cn/auth/realms/copilot', ...extra })).toString('base64url') + '.mock_signature';
}
function account(sub = 'test-user-123456', iat = now - 100) {
  return { alias: '本地测试', refreshToken: jwt(sub, 'Offline', { iat }), accessToken: jwt(sub, 'Bearer', { iat }) };
}
function run(input, options = {}) {
  const store = new Map(options.entries || []), messages = [], writes = [];
  let done = 0, network = 0;
  const context = {
    console: { log: s => messages.push(String(s)) },
    $notification: { post: (...s) => messages.push(s.join(' ')) },
    $persistentStore: {
      read(key) { if (options.readHook) options.readHook(key, store); return store.has(key) ? store.get(key) : null; },
      write(value, key) {
        writes.push(key);
        if (options.failKey === key || options.failRelease && key === L && value === null) return false;
        if (value === null) store.delete(key); else store.set(key, value);
        return true;
      }
    },
    $httpClient: new Proxy({}, { get() { network++; throw new Error('no network permitted'); } }),
    fetch() { network++; throw new Error('no fetch permitted'); },
    $trigger: options.trigger === undefined ? 'editor' : options.trigger,
    $script: { type: options.type || 'generic' }, $done() { done++; }
  };
  if (!options.noAtob) context.atob = s => Buffer.from(s, 'base64').toString('binary');
  const code = input === undefined ? source : source.replace('\n[]\n', '\n' + JSON.stringify(input) + '\n');
  vm.runInNewContext(code, context, { timeout: 3000 });
  assert.strictEqual(done, 1);
  assert.strictEqual(network, 0);
  assert(!messages.some(s => /eyJ[A-Za-z0-9_-]+\./.test(s)), 'no credentials in messages');
  return { store, messages, writes, ok: messages.some(s => s.includes('本机导入成功')) };
}
const good = account();
let r = run();
assert(!r.ok && r.writes.length === 0, 'unfilled template never writes');
r = run([good]);
assert(r.ok && !r.store.has(L));
const firstRaw = r.store.get(K), first = JSON.parse(firstRaw)[0];
assert.strictEqual(first.uid, 'test-user-123456');
assert.strictEqual(first.refreshToken, good.refreshToken);
assert.strictEqual(first.accessToken, good.accessToken);
assert.strictEqual(first.state, 'ready');
r = run([good], { entries: [[K, firstRaw]] });
assert(r.ok && r.store.get(K) === firstRaw && r.writes.length === 0, 'same JSON is a no-op');
r = run({ refresh_token: good.refreshToken }, { noAtob: true });
assert(r.ok && JSON.parse(r.store.get(K))[0].accessToken === '', 'RT-only and built-in base64 fallback');
r = run({ accounts: [good, account('test-user-654321')] });
assert(r.ok && JSON.parse(r.store.get(K)).length === 2, 'accounts wrapper supports multiple accounts');
const existing = JSON.stringify([{ ...first, activityAttemptDate: '2026-12-16', customField: true }]);
r = run(account(first.uid, now - 10), { entries: [[K, existing]] });
assert(r.ok && JSON.parse(r.store.get(K))[0].customField === true);
assert.strictEqual(JSON.parse(r.store.get(K))[0].activityAttemptDate, '2026-12-16', 'existing activity metadata preserved');
const invalids = [[], null, 5, [good, good], [good, {}], { data: good }, { accounts: {} },
  { ...good, refresh_token: 'different' }, { ...good, accessToken: jwt('other-user', 'Bearer') },
  { ...good, refreshToken: jwt(first.uid, 'Bearer') }, { ...good, alias: 'x'.repeat(33) },
  { ...good, alias: 123 }, { ...good, refreshToken: jwt(first.uid, 'Offline', { exp: now - 1 }) },
  { ...good, refreshToken: jwt(first.uid, 'Offline', { iss: 'https://untrusted.invalid' }) },
  { ...good, refreshToken: jwt(first.uid, 'Offline', { iat: -1 }) },
  account(first.uid, now - 500),
  { ...good, refreshToken: jwt(first.uid, 'Offline', { nonce: 'same-iat-but-different' }) }
];
for (const value of invalids) {
  const failed = run(value, { entries: [[K, firstRaw]] });
  assert(!failed.ok, 'invalid input not successful');
  assert.strictEqual(failed.store.get(K), firstRaw, 'invalid batch never changes vault');
  assert.strictEqual(failed.writes.length, 0, 'no partial write');
}
for (const trigger of ['intent', 'http-api', 'button']) {
  r = run([good], { trigger }); assert(!r.ok && r.writes.length === 0, 'only local editor input');
}
r = run([good], { trigger: '', type: 'cron' }); assert(!r.ok && r.writes.length === 0);
r = run([good], { type: 'cron' }); assert(r.ok, 'editor default mock type may be cron');
for (const lock of ['broken', JSON.stringify({ owner: 'other', started: Date.now() }), JSON.stringify({ owner: 'other', started: Date.now() + 100000 })]) {
  r = run([good], { entries: [[L, lock]] }); assert(!r.ok && r.writes.length === 0, 'active/invalid lock blocks writes');
}
r = run([good], { entries: [[L, JSON.stringify({ owner: 'old', started: Date.now() - 40 * 60000 })]] });
assert(r.ok && !r.store.has(L), 'stale lock expires');
for (const failKey of [L, K]) {
  r = run([good], { failKey }); assert(!r.ok && !r.store.has(K)); assert(!r.store.has(L), 'owned lock released on failure');
}
r = run([good], { failRelease: true }); assert(r.ok && r.messages.some(s => s.includes('运行锁清理未确认成功')));
for (const broken of ['bad-json', '{}', JSON.stringify([{ uid: 'broken', refreshToken: '' }])]) {
  r = run([good], { entries: [[K, broken]] }); assert(!r.ok && r.store.get(K) === broken && r.writes.length === 0);
}
let reads = 0;
r = run([good], { readHook(key, store) { if (key === K && ++reads === 2) store.set(K, 'concurrent-change'); } });
assert(!r.ok && r.store.get(K) === 'concurrent-change', 'concurrent vault changes not overwritten');
assert(!/\$httpClient|\bfetch\s*\(|\beval\s*\(|new\s+Function|import\s*\(/.test(source), 'no networking or dynamic code loading in delivered script');
console.log('PASS: local editor import, default no-op, multi-account and RT-only, UTF-8 fallback, shared vault compatibility, merge/idempotence, invalid-batch atomicity, issuer/identity/expiry checks, lock/race/failure handling, no HTTP or token output.');
