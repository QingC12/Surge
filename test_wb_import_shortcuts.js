'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const source = fs.readFileSync(path.join(__dirname, 'wb_multi.js'), 'utf8');
const moduleText = fs.readFileSync(process.argv[2] || path.join(__dirname, 'wb_multi.sgmodule'), 'utf8');
for (const [name, arg] of [['wb_multi_manual', 'run'], ['wb_multi_control', 'control'], ['wb_multi_import', 'import']]) {
  const line = moduleText.split('\n').find(s => s.startsWith(name + ' = '));
  assert(line && line.includes('type=generic,'), name + ' must be a manually runnable generic entry');
  assert(!line.includes('event-name='), name + ' must not require an automatic event');
  assert(line.includes('argument=' + arg + ','));
}
assert(source.includes("trigger === 'auto-interval'"), 'panel auto-refresh reads current balances');
assert(moduleText.includes('wb_multi_panel = type=generic,'), 'panel keeps generic type');
assert(moduleText.includes('wb_multi_panel = type=generic,') && moduleText.includes('timeout=180,argument=panel'), 'panel has time for read-only credit refresh');
const refreshLine = moduleText.split('\n').find(s => s.startsWith('wb_multi_refresh = '));
assert(refreshLine && refreshLine.includes('type=generic,') && refreshLine.includes('argument=refresh,') && refreshLine.includes('tag=WB多账号-只读刷新状态'), 'read-only status refresh is a manually runnable generic entry');
assert.strictEqual((moduleText.match(/type=cron,/g) || []).length, 2, 'two existing cron jobs unchanged');
function jwt(sub, typ) {
  const payload = { sub, typ, iat: 1000, iss: 'https://www.workbuddy.cn/auth/realms/copilot' };
  return 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.mock_signature';
}
async function runImport(parameter, existing, lock) {
  const store = new Map();
  if (existing !== undefined) store.set('wbm.accounts.v1', existing);
  if (lock) store.set('wbm.runlock.v1', JSON.stringify({ owner: 'mock-run', started: Date.now() }));
  const notifications = [], logs = [];
  let httpCalls = 0, done = 0;
  const context = {
    console: { log: s => logs.push(String(s)) }, Date, Math, JSON, Number, String, Object, Array, RegExp, Error, Promise,
    atob: s => Buffer.from(s, 'base64').toString('binary'), setTimeout,
    $persistentStore: {
      read: key => store.has(key) ? store.get(key) : null,
      write: (value, key) => { if (value === null) store.delete(key); else store.set(key, value); return true; }
    },
    $httpClient: { get() { httpCalls++; throw new Error('import must not request network'); }, post() { httpCalls++; throw new Error('import must not request network'); } },
    $notification: { post: (...args) => notifications.push(args.join(' ')) },
    $script: { type: 'event' }, $event: { name: 'manually' },
    $argument: 'import', $trigger: 'intent', $intent: { parameter }, $done: () => done++
  };
  vm.createContext(context);
  await vm.runInContext(source, context);
  assert.strictEqual(done, 1);
  assert.strictEqual(httpCalls, 0, 'import never signs in, refreshes or chats');
  assert(![...notifications, ...logs].some(s => /eyJ[A-Za-z0-9_-]+\./.test(s)), 'no token in notifications or logs');
  return { raw: store.get('wbm.accounts.v1'), notifications };
}
(async () => {
  const valid = [{ alias: 'test account', accessToken: jwt('mock-user-123456', 'Bearer'), refreshToken: jwt('mock-user-123456', 'Offline') }];
  const imported = await runImport(JSON.stringify(valid));
  assert.strictEqual(JSON.parse(imported.raw)[0].uid, 'mock-user-123456');
  assert(imported.notifications.some(s => s.includes('本机导入成功')));
  const rtOnly = await runImport(JSON.stringify({ refresh_token: jwt('mock-user-654321', 'Offline') }));
  assert.strictEqual(JSON.parse(rtOnly.raw)[0].uid, 'mock-user-654321');
  for (const invalid of ['', '{invalid', JSON.stringify({ accounts: valid }), JSON.stringify([{ refreshToken: jwt('mock-user-123456', 'Offline'), accessToken: jwt('mock-other-999999', 'Bearer') }])]) {
    const result = await runImport(invalid, imported.raw);
    assert.strictEqual(result.raw, imported.raw, 'failed import preserves account pool');
    assert(!result.notifications.some(s => s.includes('本机导入成功')));
  }
  const locked = await runImport(JSON.stringify(valid), imported.raw, true);
  assert.strictEqual(locked.raw, imported.raw, 'active run prevents import writes');
  console.log('PASS: generic manual entries, Shortcuts JSON parameter, AT/RT and RT-only import, failure atomicity, lock, no HTTP requests or token output.');
})().catch(e => { console.error(e.message); process.exit(1); });
