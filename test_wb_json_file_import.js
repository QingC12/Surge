const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');
const ROOT = __dirname;
const bundle = fs.readFileSync(ROOT + '/wb_json_file_import.js', 'utf8');
const compiled = new vm.Script(bundle, { filename: 'wb_json_file_import.js' });
const vault = new Map();
const notifications = [];
function invoke(method, path, headers = {}, body = '') {
  let result;
  const storage = {
    read(key) { return vault.has(key) ? vault.get(key) : null; },
    write(value, key) { if (value === null) vault.delete(key); else vault.set(key, value); return true; }
  };
  const context = {
    $request: { url: 'http://198.51.100.1' + path, method, headers: Object.assign({ Host: '198.51.100.1' }, headers), body },
    $persistentStore: storage,
    $notification: { post(...args) { notifications.push(args.join(' ')); } },
    $done(value) { result = value; },
    crypto: crypto.webcrypto,
    URL, TextDecoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Object, String, Number, Error, RegExp,
    encodeURIComponent, decodeURIComponent, escape, unescape, btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'), console: { log() {} }
  };
  const vmContext = vm.createContext(context);
  vmContext.self = vmContext;
  compiled.runInContext(vmContext, { timeout: 120000 });
  assert(result && result.response, 'handler always returns response');
  return { ...result.response, context };
}
function jsonResponse(response) { return JSON.parse(response.body); }
function b64(bytes) { return Buffer.from(bytes).toString('base64'); }
function token(claims) { return Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature'; }
const host = '198.51.100.1';
const moduleText = fs.readFileSync(ROOT + '/wb_multi.sgmodule', 'utf8');
const routeLine = moduleText.split(/\r?\n/).find(line => line.startsWith('wb_json_file_import = '));
assert(routeLine && routeLine.includes('type=http-request') && routeLine.includes('engine=webview') && routeLine.includes('requires-body=true'));
const patternText = routeLine.match(/pattern=([^,]+)/)[1];
const routePattern = new RegExp(patternText);
assert(routePattern.test('http://198.51.100.1/'));
assert(routePattern.test('http://198.51.100.1/app.js'));
assert(!routePattern.test('https://198.51.100.1/'));
assert(!routePattern.test('http://198.51.100.2/'));
assert(moduleText.includes('IP-CIDR,198.51.100.1/32,REJECT,no-resolve'));
let page = invoke('GET', '/', { Accept: 'text/html' });
assert.equal(page.status, 200);
assert(page.body.includes('选择 JSON 文件'));
assert(page.body.includes('http://198.51.100.1/'));
const worker = invoke('GET', '/workdaddy-worker.js', {});
assert.equal(worker.status, 200);
assert(worker.body.includes("importScripts('/workdaddy.js')"));
assert(worker.headers['Content-Security-Policy'].includes("worker-src 'self'"));
assert.equal(invoke('GET', '/bad', {}).status, 404);
assert.equal(invoke('POST', '/api/session', { Origin: 'http://evil.example', 'Content-Type': 'application/json', 'X-WB-Action': 'open' }, '{}').status, 403);
assert.equal(invoke('POST', '/api/session', { Host: '198.51.100.2', Origin: 'http://198.51.100.1', 'Content-Type': 'application/json', 'X-WB-Action': 'open' }, '{}').status, 403);
function createSession() {
  const response = invoke('POST', '/api/session', { Origin: 'http://' + host, 'Content-Type': 'application/json', 'X-WB-Action': 'open' }, '{}');
  assert.equal(response.status, 200);
  return { data: jsonResponse(response), nacl: response.context.nacl };
}
const session = createSession();
const now = Math.floor(Date.now() / 1000);
const rt = token({ typ: 'offline', sub: 'probe-user-001', iat: now, exp: now + 3600 });
const plain = Buffer.from(JSON.stringify({ accounts: [{ refreshToken: rt, alias: 'probe' }] }), 'utf8');
const secret = new Uint8Array(32).fill(19);
const keyPair = session.nacl.box.keyPair.fromSecretKey(secret);
const nonce = new Uint8Array(24).fill(23);
const cipher = session.nacl.box(new Uint8Array(plain), nonce, Buffer.from(session.data.publicKey, 'base64'), keyPair.secretKey);
const envelope = JSON.stringify({ v: 1, id: session.data.id, cap: session.data.cap, publicKey: b64(keyPair.publicKey), nonce: b64(nonce), box: b64(cipher) });
assert(!envelope.includes(rt), 'credential never appears in HTTP body');
const imported = invoke('POST', '/api/import', { Origin: 'http://' + host, 'Content-Type': 'application/json', 'X-WB-Action': 'import' }, envelope);
assert.equal(imported.status, 200);
const result = jsonResponse(imported);
assert.equal(result.ok, true);
assert.equal(result.counts.added, 1);
assert.equal(JSON.parse(vault.get('wbm.accounts.v1'))[0].uid, 'probe-user-001');
assert(!JSON.stringify(result).includes(rt));
assert(!notifications.join('\n').includes(rt));
const replay = invoke('POST', '/api/import', { Origin: 'http://' + host, 'Content-Type': 'application/json', 'X-WB-Action': 'import' }, envelope);
assert.equal(replay.status, 403);
const before = vault.get('wbm.accounts.v1');
const invalidSession = createSession();
const badPlain = Buffer.from('{broken', 'utf8');
const badCipher = invalidSession.nacl.box(new Uint8Array(badPlain), nonce, Buffer.from(invalidSession.data.publicKey, 'base64'), keyPair.secretKey);
const badEnvelope = JSON.stringify({ v: 1, id: invalidSession.data.id, cap: invalidSession.data.cap, publicKey: b64(keyPair.publicKey), nonce: b64(nonce), box: b64(badCipher) });
const bad = invoke('POST', '/api/import', { Origin: 'http://' + host, 'Content-Type': 'application/json', 'X-WB-Action': 'import' }, badEnvelope);
assert.notEqual(bad.status, 200);
assert.equal(vault.get('wbm.accounts.v1'), before, 'invalid JSON leaves vault unchanged');
assert(!bad.body.includes(rt));
console.log('PASS: IP-literal request interception, page routes, origin/host rejection, encrypted credentials, one-use session, shared vault write, invalid-input atomicity, and no token output.');
