'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const vm = require('vm');
const zlib = require('zlib');
const secure = require('/tmp/workdaddy-M87/scripts/secure-transfer.js');
const bundle = fs.readFileSync(__dirname + '/import-web/workdaddy.bundle.js', 'utf8');
const ctx = { console, setTimeout, clearTimeout, Promise, Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, DecompressionStream,
  atob: s => Buffer.from(s, 'base64').toString('binary'), btoa: s => Buffer.from(s, 'binary').toString('base64') };
vm.createContext(ctx);
vm.runInContext(bundle, ctx, { timeout: 30000 });
const decoder = ctx.WBWorkDaddy;
assert(decoder && typeof decoder.decodeWorkDaddy === 'function');
const now = Math.floor(Date.now() / 1000);
function jwt(claims) { return Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature'; }
const at = jwt({ typ: 'bearer', sub: 'fake-user-001', iss: 'https://www.workbuddy.cn/auth/realms/copilot', iat: now, exp: now + 3600 });
const rt = jwt({ typ: 'offline', sub: 'fake-user-001', iss: 'https://www.workbuddy.cn/auth/realms/copilot', iat: now, exp: now + 86400 });
const info = JSON.stringify({ account: { uid: 'fake-user-001', nickname: '虚构账号', type: 'personal' }, auth: { accessToken: at, refreshToken: rt, domain: 'https://www.workbuddy.cn' } });
const payload = { exportType: 'WorkDaddy-accounts', version: 2, accounts: [{ uid: 'fake-user-001', info }] };
function decode(text, password) { return decoder.decodeWorkDaddy(text, password); }
(async () => {
  const v3 = secure.createEncryptedExport('accounts', payload, 'correct-password');
  if (process.argv.includes('--write-fixture')) fs.writeFileSync(__dirname + '/fake_workdaddy_v3.json', v3);
  const out3 = JSON.parse(await decode(v3, 'correct-password'));
  assert.equal(out3.accounts.length, 1); assert.equal(out3.accounts[0].refreshToken, rt); assert.equal(out3.accounts[0].accessToken, at); assert.equal(out3.accounts[0].alias, '虚构账号');
  await assert.rejects(() => decode(v3, 'wrong-password'), e => decoder.errorMessage(e).includes('密码错误'));

  const v2 = secure.createLegacyEncryptedExport('accounts', payload, 'legacy-password');
  const out2 = JSON.parse(await decode(v2, 'legacy-password'));
  assert.equal(out2.accounts[0].refreshToken, rt);
  const v1 = (() => {
    const salt = Buffer.from('WorkDaddy-account-export-v1');
    const key = crypto.scryptSync('workdaddy', salt, 32);
    const iv = Buffer.alloc(12, 7); const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([c.update(JSON.stringify(payload)), c.final()]);
    return JSON.stringify({ wbsExport: 'WorkDaddy', version: 1, data: Buffer.concat([iv, c.getAuthTag(), encrypted]).toString('base64') });
  })();
  const out1 = JSON.parse(await decode(v1, ''));
  assert.equal(out1.accounts[0].refreshToken, rt);

  const passwordless = JSON.parse(v3); passwordless.protected = false;
  await assert.rejects(() => decode(JSON.stringify(passwordless), 'correct-password'), e => decoder.errorMessage(e).includes('不支持'));
  const inner = JSON.parse(info); inner.auth.refreshToken = { $wbEncrypted: 1, envelope: 'not-a-real-envelope' };
  const innerPayload = { ...payload, accounts: [{ uid: 'fake-user-001', info: JSON.stringify(inner) }] };
  const innerFile = secure.createEncryptedExport('accounts', innerPayload, 'inner-password');
  await assert.rejects(() => decode(innerFile, 'inner-password'), e => decoder.errorMessage(e).includes('$wbEncrypted'));

  const enterprise = JSON.parse(info); enterprise.account.type = 'ultimate';
  const enterpriseFile = secure.createEncryptedExport('accounts', { ...payload, accounts: [{ uid: 'fake-user-001', info: JSON.stringify(enterprise) }] }, 'enterprise-password');
  await assert.rejects(() => decode(enterpriseFile, 'enterprise-password'), e => decoder.errorMessage(e).includes('企业版'));
  const broken = JSON.parse(v3); broken.data = broken.data.slice(0, -8) + '========';
  await assert.rejects(() => decode(JSON.stringify(broken), 'correct-password'));
  console.log('PASS: WorkDaddy v3/v2/v1 decrypt, password errors, passwordless rejection, inner encrypted-token rejection, enterprise rejection, and corruption handling.');
})().catch(e => { console.error(e); process.exit(1); });
