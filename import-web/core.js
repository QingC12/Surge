/* WorkBuddy file import core: strict JSON data only, no network, same main-module vault and lock. */
'use strict';
function wbImportJson(text) {
  const VAULT = 'wbm.accounts.v1';
  const LOCK = 'wbm.runlock.v1';
  const MAX_AGE = 35 * 60 * 1000;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const messages = {
    input: '文件不是有效 JSON，或超过512 KiB；原账号池未更改。',
    empty: 'JSON 中没有账号记录。',
    shape: '账号结构不支持。支持单个账号对象、账号数组，或含 accounts 数组的对象。',
    fields: '令牌字段必须是字符串；同时存在两种同义字段时，内容必须相同。',
    token: '缺少有效格式的 refreshToken / refresh_token，或令牌身份、类型不正确。',
    pair: 'accessToken 与 refreshToken 不属于同一账号；本次未导入。',
    issuer: '仅支持国内 WorkBuddy / CodeBuddy 账号签发域。',
    expired: '刷新令牌已过期或时间字段异常，请从电脑重新导出。',
    alias: 'alias 必须是字符串，且最多32字符。',
    duplicate: '本次 JSON 包含重复账号身份，请整理后重试。',
    older: '本次含比 Surge 已保存版本更旧的刷新令牌，已拒绝覆盖。',
    store: '无法读取 Surge 本机存储，未执行导入。',
    corrupt: '已有账号池结构异常，已停止以保护原数据。',
    busy: '签到或另一次导入正在运行；等任务结束后再试，不要强行清除锁。',
    race: '本机账号或运行锁发生变化，本次已停止；请稍后重试。',
    lockwrite: '无法保存运行锁，未导入账号。',
    save: '账号保存失败或回读不一致，未确认成功；请勿反复运行。',
    unknown: '导入未完成。请只提供提示文字，不要分享含账号的脚本或日志。'
  };
  function fail(code) { const e = new Error(code); e.wbCode = code; throw e; }
  function read(key) { try { return $persistentStore.read(key); } catch (_) { fail('store'); } }
  function write(value, key) { try { return $persistentStore.write(value, key) === true; } catch (_) { return false; } }
  function readLock() {
    const raw = read(LOCK);
    if (raw == null || raw === '') return null;
    try {
      const value = JSON.parse(raw);
      const started = Number(typeof value === 'number' ? value : value.started);
      if (!Number.isFinite(started) || !started || started > Date.now() || Date.now() - started < MAX_AGE) return value || { owner: 'invalid' };
      return null;
    } catch (_) { return { owner: 'invalid' }; }
  }
  function decodeClaims(token) {
    if (typeof token !== 'string' || !/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) fail('token');
    try {
      let p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (p.length % 4) p += '=';
      let binary = '';
      if (typeof atob === 'function') binary = atob(p);
      else {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        for (let i = 0; i < p.length; i += 4) {
          const n = (alphabet.indexOf(p[i]) << 18) | (alphabet.indexOf(p[i + 1]) << 12)
            | ((p[i + 2] && p[i + 2] !== '=') ? alphabet.indexOf(p[i + 2]) << 6 : 0)
            | ((p[i + 3] && p[i + 3] !== '=') ? alphabet.indexOf(p[i + 3]) : 0);
          binary += String.fromCharCode((n >> 16) & 255);
          if (p[i + 2] && p[i + 2] !== '=') binary += String.fromCharCode((n >> 8) & 255);
          if (p[i + 3] && p[i + 3] !== '=') binary += String.fromCharCode(n & 255);
        }
      }
      let text;
      try { text = decodeURIComponent(escape(binary)); } catch (_) { text = binary; }
      const claims = JSON.parse(text);
      if (!claims || typeof claims !== 'object' || Array.isArray(claims)) fail('token');
      return claims;
    } catch (_) { fail('token'); }
  }
  function tokenField(item, camel, snake) {
    const values = [camel, snake].filter(k => own(item, k)).map(k => item[k]);
    if (values.some(v => typeof v !== 'string')) fail('fields');
    const trimmed = values.map(v => v.trim().replace(camel === 'accessToken' ? /^Bearer\s+/i : /$^/, ''));
    if (trimmed.length === 2 && trimmed[0] !== trimmed[1]) fail('fields');
    return trimmed[0] || '';
  }
  function validate(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('shape');
    const refreshToken = tokenField(item, 'refreshToken', 'refresh_token');
    const accessToken = tokenField(item, 'accessToken', 'access_token');
    const rc = decodeClaims(refreshToken), ac = accessToken ? decodeClaims(accessToken) : {};
    if (String(rc.typ || '').toLowerCase() !== 'offline' || typeof rc.sub !== 'string' || !rc.sub) fail('token');
    if (accessToken && (String(ac.typ || '').toLowerCase() !== 'bearer' || typeof ac.sub !== 'string' || !ac.sub)) fail('token');
    if (accessToken && ac.sub !== rc.sub) fail('pair');
    const issuers = ['https://www.codebuddy.cn/auth/realms/copilot', 'https://www.workbuddy.cn/auth/realms/copilot', 'https://copilot.tencent.com/auth/realms/copilot'];
    for (const c of [ac, rc]) {
      if (c.iss && !issuers.includes(c.iss)) fail('issuer');
      if (c.iat != null && (!Number.isFinite(Number(c.iat)) || Number(c.iat) < 0 || Number(c.iat) > Date.now() / 1000 + 300)) fail('token');
    }
    if (rc.exp != null && (!Number.isFinite(Number(rc.exp)) || Number(rc.exp) <= Date.now() / 1000)) fail('expired');
    if (own(item, 'alias') && typeof item.alias !== 'string') fail('alias');
    const alias = (item.alias || '').trim();
    if (alias.length > 32) fail('alias');
    return { uid: rc.sub, refreshToken, accessToken, alias, iat: Number(rc.iat || 0) };
  }
  let owner = '', saved = false, summary = '', releaseFailed = false, counts = null, outcome = null;
  try {
    if (readLock()) fail('busy');
    if (typeof text !== 'string' || text.length > 524288) fail('input');
    let input;
    try { input = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { fail('input'); }
    if (input && !Array.isArray(input) && own(input, 'accounts')) {
      if (!Array.isArray(input.accounts) || own(input, 'refreshToken') || own(input, 'refresh_token')) fail('shape');
      input = input.accounts;
    }
    const items = Array.isArray(input) ? input : [input];
    if (!items.length) fail('empty');
    if (items.length > 100) fail('shape');
    const incoming = items.map(validate);
    if (new Set(incoming.map(r => r.uid)).size !== incoming.length) fail('duplicate');
    const snapshot = read(VAULT);
    let rows;
    try { rows = snapshot == null || snapshot === '' ? [] : JSON.parse(snapshot); } catch (_) { fail('corrupt'); }
    if (!Array.isArray(rows) || rows.some(r => !r || typeof r.uid !== 'string' || !r.uid || typeof r.refreshToken !== 'string' || !r.refreshToken) || new Set(rows.map(r => r.uid)).size !== rows.length) fail('corrupt');
    let added = 0, updated = 0, unchanged = 0;
    for (const item of incoming) {
      const index = rows.findIndex(r => r.uid === item.uid);
      const prior = index >= 0 ? rows[index] : null;
      if (prior) {
        let oldClaims;
        try { oldClaims = decodeClaims(prior.refreshToken); } catch (_) { fail('corrupt'); }
        if (oldClaims.sub !== item.uid || !Number.isFinite(Number(oldClaims.iat || 0)) || Number(oldClaims.iat || 0) < 0 || Number(oldClaims.iat || 0) > Date.now() / 1000 + 300) fail('corrupt');
        if (prior.refreshToken !== item.refreshToken && item.iat <= Number(oldClaims.iat || 0)) fail('older');
      }
      const alias = item.alias || (prior && prior.alias) || '';
      const sameRT = prior && prior.refreshToken === item.refreshToken;
      const accessToken = sameRT ? (prior.accessToken || item.accessToken) : item.accessToken;
      if (sameRT && accessToken === (prior.accessToken || '') && alias === (prior.alias || '')) { unchanged++; continue; }
      const record = Object.assign({}, prior || {}, { uid: item.uid, alias, accessToken, refreshToken: item.refreshToken, capturedAt: Date.now(), state: 'ready' });
      if (prior) { rows[index] = record; updated++; } else { rows.push(record); added++; }
    }
    summary = '新增 ' + added + '，更新 ' + updated + '，未变化 ' + unchanged + '；当前共 ' + rows.length + ' 个账号。';
    counts = { added, updated, unchanged, total: rows.length };
    const serialized = JSON.stringify(rows);
    if (serialized.length > 1500000) fail('shape');
    if (added || updated) {
      // persistentStore has no atomic compare-and-swap. Do not run two imports or a sign-in together.
      if (readLock()) fail('busy');
      if (read(VAULT) !== snapshot) fail('race');
      owner = 'wb-file-import-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      if (!write(JSON.stringify({ owner, started: Date.now() }), LOCK)) fail('lockwrite');
      const currentLock = readLock();
      if (!currentLock || currentLock.owner !== owner || read(VAULT) !== snapshot) fail('race');
      if (!write(serialized, VAULT) || read(VAULT) !== serialized) fail('save');
    }
    saved = true;
  } catch (e) {
    const code = e && e.wbCode;
    outcome = { ok: false, code: code && Object.prototype.hasOwnProperty.call(messages, code) ? code : 'unknown', message: messages[code] || messages.unknown };
  } finally {
    if (owner) {
      try {
        const current = readLock();
        if (current && current.owner === owner) releaseFailed = !write(null, LOCK);
      } catch (_) { releaseFailed = true; }
    }
  }
  if (saved) return { ok: true, message: summary + '只保存到 Surge 本机；未执行签到或对话。', counts,
    warning: releaseFailed ? '锁清理未确认成功，请等35分钟再运行主模块。' : '' };
  return outcome || { ok: false, code: 'unknown', message: messages.unknown };
}
