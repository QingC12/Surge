/* WorkDaddy export compatibility, audited against M87shaonv/workdaddy-M87
 * cb773a8205f24d64ce6d869a715593279ba68086. Password is browser-only.
 * Node crypto.scryptSync defaults: N=16384, r=8, p=1, key=32 bytes.
 * No network, storage, dynamic code, or Electron at-rest key extraction.
 */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { gcm } from '@noble/ciphers/aes';

const LIMIT = 524288;
const SOURCE_LIMIT = 4194304;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = o => !!o && typeof o === 'object' && !Array.isArray(o);
const messages = Object.freeze({
  json: '文件不是有效 JSON，账号池未更改。',
  size: '解密后的内容超过512 KiB；请在电脑上分批导出。WorkDaddy 原始加密文件上限4 MiB。',
  version: '不支持此 WorkDaddy 导出版本或加密参数，请使用 v2/v3 账号导出。',
  kind: '这不是 WorkDaddy 账号备份；会话、快捷短语等导出不能用于账号导入。',
  password: '请输入导出时设置的密码；旧 v1 文件未设密码时可留空。',
  passwordLength: '导出密码不能超过1024个字符。',
  passwordless: 'WorkDaddy 账号备份不支持 protected:false 无密码信封。',
  encoding: 'WorkDaddy 备份的 salt 或加密数据不完整，请从电脑重新导出。',
  decrypt: '密码错误或备份已损坏。未向 Surge 提交账号，请核对密码后重试。',
  gzip: '备份解密后无法正确解压，可能已损坏；请重新导出。',
  payload: 'WorkDaddy 备份内部结构不完整；整批未提交，请重新导出账号。',
  identity: '备份条目标识与内部账号不一致；整批未提交。',
  enterprise: '此备份含企业版或独享版登录上下文；当前 Surge 账号池不能可靠区分它们，整批未提交。',
  inner: '外层备份已打开，但账号令牌仍被 WorkBuddy 客户端单独加密（$wbEncrypted）。导出密码不能解开这层加密；整批未提交。请在电脑端取得可用的明文令牌导出，或使用现有登录捕获方式。',
  fields: '备份中的令牌字段类型不正确或同义字段冲突；整批未提交。',
  refresh: '备份中没有可用的 refreshToken / refresh_token；整批未提交。',
  accounts: '一次只支持1至100个账号，请在电脑上分批导出。',
  browser: '当前 Safari 缺少本机解压或 UTF-8 能力；请更新系统后重试。',
  kdf: 'Safari 未能在本机完成 WorkDaddy 密钥派生；密码尚未校验，账号池未更改。请关闭其他占用较高的页面后重试。'});
function fail(code) { const e = new Error('workdaddy-import'); e.wbImportCode = code; throw e; }
export function errorMessage(error) { return error && own(messages, error.wbImportCode) ? messages[error.wbImportCode] : ''; }
function utf8(text) { return new TextEncoder().encode(text); }
function parse(text) { try { return JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { fail('json'); } }
function decodeText(bytes) {
  if (typeof TextDecoder !== 'function') fail('browser');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (_) { fail('payload'); }
}
function base64(value, max) {
  if (typeof value !== 'string' || value.length > Math.ceil(max / 3) * 4 || value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) fail('encoding');
  let raw;
  try { raw = atob(value); } catch (_) { fail('encoding'); }
  if (raw.length > max || btoa(raw) !== value) fail('encoding');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
// Native streaming decompression keeps memory bounded to the configured output limit.
async function gunzipBounded(bytes) {
  if (typeof DecompressionStream !== 'function') fail('browser');
  if (bytes.length < 18 || bytes[0] !== 31 || bytes[1] !== 139 || bytes[2] !== 8) fail('gzip');
  const trailer = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8, 8);
  const size = trailer.getUint32(4, true);
  if (size > LIMIT) fail('size');
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter(), reader = stream.readable.getReader();
  let length = 0, output;
  const chunks = [];
  const reading = (async () => {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      const chunk = item.value;
      length += chunk.length;
      if (length > LIMIT) { chunk.fill(0); fail('size'); }
      chunks.push(chunk);
    }
  })();
  try {
    for (let i = 0; i < bytes.length; i += 4096) await writer.write(bytes.subarray(i, i + 4096));
    await writer.close();
    await reading;
    if (length !== size) fail('gzip');
    output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  } catch (e) {
    if (output) output.fill(0);
    try { await writer.abort(); } catch (_) {}
    try { await reader.cancel(); } catch (_) {}
    if (e && e.wbImportCode) throw e;
    fail('gzip');
  } finally { for (const chunk of chunks) chunk.fill(0); }
}

async function open(envelope, password, progress) {
  if (!object(envelope) || envelope.wbsExport !== 'WorkDaddy') fail('version');
  const version = envelope.version == null ? 1 : Number(envelope.version);
  if (![1, 2, 3].includes(version) || (envelope.version != null && !['number', 'string'].includes(typeof envelope.version))) fail('version');
  if (own(envelope, 'exportType') && envelope.exportType !== 'accounts') fail('kind');
  if (own(envelope, 'kdf') && envelope.kdf !== 'aes-256-gcm+scrypt') fail('version');
  if (version === 3 && (envelope.kdf !== 'aes-256-gcm+scrypt' || envelope.compression !== 'gzip')) fail('version');
  if (version !== 3 && own(envelope, 'compression')) fail('version');
  if (envelope.protected === false) fail('passwordless');
  if (own(envelope, 'protected') && envelope.protected !== true) fail('version');
  if (typeof password !== 'string') password = '';
  if (password.length > 1024) fail('passwordLength');
  if (version > 1 && !password.trim()) fail('password');
  if (version === 1 && !password.trim()) password = 'workdaddy';
  let salt, packed, secret, sealed, plain, expanded, pass;
  try {
    salt = version === 1 ? utf8('WorkDaddy-account-export-v1') : base64(envelope.salt, 16);
    if (version > 1 && salt.length !== 16) fail('encoding');
    packed = base64(envelope.data, SOURCE_LIMIT);
    if (packed.length <= 28) fail('encoding');
    pass = utf8(password); password = '';
    try {
      secret = await scryptAsync(pass, salt, { N: 16384, r: 8, p: 1, dkLen: 32, asyncTick: 10 });
    } catch (_) { fail('kdf'); }
    pass.fill(0); pass = null;
    // Node packs IV || TAG || CIPHERTEXT; noble accepts CIPHERTEXT || TAG.
    sealed = new Uint8Array(packed.length - 12);
    sealed.set(packed.subarray(28)); sealed.set(packed.subarray(12, 28), packed.length - 28);
    try { plain = gcm(secret, packed.subarray(0, 12)).decrypt(sealed); } catch (_) { fail('decrypt'); }
    expanded = version === 3 ? await gunzipBounded(plain) : plain;
    if (expanded.length > LIMIT) fail('size');
    const payload = parse(decodeText(expanded));
    if (!object(payload) || (version > 1 && payload.exportType !== 'WorkDaddy-accounts') || (own(payload, 'exportType') && payload.exportType !== 'WorkDaddy-accounts')) fail('kind');
    return payload;
  } finally {
    password = '';
    for (const bytes of [salt, packed, secret, sealed, plain, expanded, pass]) if (bytes) bytes.fill(0);
  }
}

function isEncryptedEnvelope(value) {
  return object(value) && value.$wbEncrypted === 1 && typeof value.envelope === 'string';
}
function tokenField(source, camel, snake, extra) {
  const values = [camel, snake].concat(extra || []).filter(k => own(source, k)).map(k => source[k]);
  if (!values.length) { if (camel === 'refreshToken') fail('refresh'); return ''; }
  if (values.some(isEncryptedEnvelope)) fail('inner');
  if (values.some(v => typeof v !== 'string')) fail('fields');
  const clean = values.map(v => v.trim().replace(camel === 'accessToken' ? /^Bearer\s+/i : /$^/, ''));
  if (clean.length === 2 && clean[0] !== clean[1]) fail('fields');
  return clean[0] || '';
}
function safeUid(value) {
  const uid = String(value == null ? '' : value).trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) fail('identity');
  return uid;
}
function normalizePayload(payload) {
  const list = payload && Array.isArray(payload.accounts) ? payload.accounts : null;
  if (!list || !list.length || list.length > 100) fail('accounts');
  const seenOuter = new Set(), records = [];
  for (const item of list) {
    if (!object(item) || typeof item.info !== 'string' || item.info.length > LIMIT) fail('payload');
    const outerUid = safeUid(item.uid);
    if (seenOuter.has(outerUid)) fail('identity');
    seenOuter.add(outerUid);
    const root = parse(item.info);
    const account = object(root.account) ? root.account : (Array.isArray(root.accounts) && object(root.accounts[0]) ? root.accounts[0] : null);
    const auth = object(root.auth) ? root.auth : null;
    if (!account || !auth) fail('payload');
    const innerUid = safeUid(account.uid);
    const rawUid = account.rawUid == null || account.rawUid === '' ? innerUid : safeUid(account.rawUid);
    const type = String(account.type || '').trim();
    const enterpriseId = String(account.enterpriseId || '').trim();
    if (enterpriseId || ['ultimate', 'exclusive'].includes(type)) fail('enterprise');
    if (outerUid !== innerUid && outerUid !== rawUid) fail('identity');
    const refreshToken = tokenField(auth, 'refreshToken', 'refresh_token');
    if (!refreshToken) fail('refresh');
    const accessToken = tokenField(auth, 'accessToken', 'access_token', ['token']);
    const alias = typeof account.nickname === 'string' ? account.nickname.trim() : '';
    records.push({ refreshToken, accessToken, alias });
  }
  const text = JSON.stringify({ accounts: records });
  if (utf8(text).length > LIMIT) fail('size');
  return text;
}
export async function decodeWorkDaddy(text, password, progress) {
  try {
    const envelope = parse(text);
    const payload = await open(envelope, password, progress);
    return normalizePayload(payload);
  } catch (error) {
    if (error && error.wbImportCode) throw error;
    fail('decrypt');
  }
}
