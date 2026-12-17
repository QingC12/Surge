/*
 * WorkBuddy Multi Check-in for Surge iOS 6
 * Account vault and orchestration inspired by public WorkBuddy check-in projects;
 * no WorkBuddy client files are read or modified.
 *
 * This script only stores credentials and status snapshots in Surge persistentStore,
 * refreshes tokens, queries check-in / current credits, and runs the configured tasks.
 * The generic panel refresh reads current credit balances; other panel fields use cached snapshots.
 * It never calls redeem, lottery, blindbox, makeup, or travel endpoints.
 */
'use strict';

const VERSION = '0.2.0-beta.3';
const STORE_KEY = 'wbm.accounts.v1';
const LOCK_KEY = 'wbm.runlock.v1';
const CURSOR_KEY = 'wbm.cursor.v1';
const MAX_PER_RUN = 6;
const RUN_BUDGET_MS = 20 * 60 * 1000;
let runOwner = '';
const BASE = 'https://www.workbuddy.cn';
const REFRESH_URL = 'https://copilot.tencent.com/v2/plugin/auth/token/refresh';
const CHAT_MODEL = 'glm-5.2';
const CHAT_TEXT = '你好，回答OK即可';
const HTTP_TIMEOUT = 90;
const USER_AGENT = 'WorkBuddy/5.12.3 WorkBuddy/5.12.3 CLI/2.181.0';

function storeRead(key) {
  try { return $persistentStore.read(key); } catch (_) { throw new Error('Surge 本机存储读取失败，已停止'); }
}
function storeWrite(value, key) {
  try { return $persistentStore.write(value, key) === true; } catch (_) { return false; }
}
function loadAccounts() {
  const raw = storeRead(STORE_KEY);
  if (raw === null || raw === '') return [];
  let rows;
  try { rows = JSON.parse(raw); } catch (_) { throw new Error('账号池损坏；已停止，避免覆盖原始数据'); }
  if (!Array.isArray(rows) || rows.some(x => !x || typeof x.uid !== 'string' || !x.uid || !x.refreshToken)) {
    throw new Error('账号池结构异常；已停止，避免覆盖原始数据');
  }
  if (new Set(rows.map(x => x.uid)).size !== rows.length) throw new Error('账号池存在重复身份，已停止');
  return rows;
}
function saveAccounts(rows) {
  if (runOwner && lockOwner() !== runOwner) throw new Error('运行锁已失效，已停止写回');
  return storeWrite(JSON.stringify(rows), STORE_KEY);
}
function activeLock() {
  const raw = storeRead(LOCK_KEY);
  if (!raw) return null;
  try {
    const lock = JSON.parse(raw);
    const started = Number(typeof lock === 'number' ? lock : lock.started);
    if (started && Date.now() - started < 35 * 60 * 1000) return lock;
  } catch (_) { return { owner: 'invalid', started: Date.now() }; }
  return null;
}
function lockOwner() {
  const lock = activeLock();
  return lock && String(lock.owner || 'legacy');
}
function assertIdle() {
  if (activeLock()) throw new Error('轮询正在运行；请结束后再导入、捕获或管理账号');
}
function b64urlDecode(s) {
  let p = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (p.length % 4) p += '=';
  let raw = '';
  if (typeof atob === 'function') raw = atob(p);
  else {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (let i = 0; i < p.length; i += 4) {
      const n = (chars.indexOf(p[i]) << 18) | (chars.indexOf(p[i + 1]) << 12)
        | ((p[i + 2] && p[i + 2] !== '=') ? chars.indexOf(p[i + 2]) << 6 : 0)
        | ((p[i + 3] && p[i + 3] !== '=') ? chars.indexOf(p[i + 3]) : 0);
      raw += String.fromCharCode((n >> 16) & 255);
      if (p[i + 2] && p[i + 2] !== '=') raw += String.fromCharCode((n >> 8) & 255);
      if (p[i + 3] && p[i + 3] !== '=') raw += String.fromCharCode(n & 255);
    }
  }
  try { return decodeURIComponent(escape(raw)); } catch (_) { return raw; }
}
function jwtClaims(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return {};
    const d = JSON.parse(b64urlDecode(parts[1]));
    return d && typeof d === 'object' ? d : {};
  } catch (_) { return {}; }
}
function isJwt(v) { return typeof v === 'string' && /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v); }
function tokenKind(token, keyName) {
  const typ = String(jwtClaims(token).typ || '').toLowerCase();
  const key = String(keyName || '').toLowerCase();
  if (typ === 'offline') return 'refresh';
  if (typ === 'bearer') return 'access';
  if (typ) return '';
  if (/refresh/.test(key)) return 'refresh';
  if (/access/.test(key)) return 'access';
  return '';
}
function validatePair(pair) {
  const ac = jwtClaims(pair.accessToken), rc = jwtClaims(pair.refreshToken);
  if (!isJwt(pair.refreshToken) || String(rc.typ || '').toLowerCase() !== 'offline' || !rc.sub) throw new Error('缺少有效的长效令牌身份');
  if (pair.accessToken && (!isJwt(pair.accessToken) || String(ac.typ || '').toLowerCase() !== 'bearer' || !ac.sub)) throw new Error('接口令牌格式或类型错误');
  if (ac.sub && String(ac.sub) !== String(rc.sub)) throw new Error('AT/RT 不属于同一账号，已拒绝保存');
  const issuers = ['https://www.codebuddy.cn/auth/realms/copilot', 'https://www.workbuddy.cn/auth/realms/copilot', 'https://copilot.tencent.com/auth/realms/copilot'];
  for (const c of [ac, rc]) if (c.iss && !issuers.includes(c.iss)) throw new Error('仅支持国内 WorkBuddy 账号签发域');
  return String(rc.sub);
}
function findTokens(root) {
  const found = { accessToken: '', refreshToken: '' };
  function visit(v, depth, key) {
    if (depth > 10 || v == null || found.accessToken && found.refreshToken) return;
    if (typeof v === 'string' && isJwt(v)) {
      const kind = tokenKind(v, key);
      if (kind === 'access' && !found.accessToken) found.accessToken = v;
      if (kind === 'refresh' && !found.refreshToken) found.refreshToken = v;
      return;
    }
    if (Array.isArray(v)) { v.forEach(x => visit(x, depth + 1, key)); return; }
    if (typeof v === 'object') Object.keys(v).forEach(k => visit(v[k], depth + 1, k));
  }
  visit(root, 0, '');
  return found;
}
function headerValue(headers, name) {
  if (!headers) return '';
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? String(headers[key] || '') : '';
}
function displayName(rec) {
  const s = String(rec.alias || '').trim();
  if (s) return s;
  return '账号-' + String(rec.uid).slice(-6);
}
function notify(title, body) {
  try { $notification.post(title, '', body); } catch (_) { console.log(title + '\n' + body); }
}
function safeText(s) { return String(s || '').replace(/[\r\n]+/g, ' ').replace(/eyJ[A-Za-z0-9._-]{30,}/g, '[token]').slice(0, 180); }
function authUrlAllowed(url) {
  return /^https:\/\/(?:(?:[a-z0-9-]+\.)*(?:workbuddy|codebuddy)\.cn|copilot\.tencent\.com)(?::443)?(?:\/|$)/i.test(url);
}
function accountFromPair(pair, oldRt) {
  const rows = loadAccounts();
  const uid = validatePair(pair);
  const index = rows.findIndex(x => String(x.uid) === uid);
  if (oldRt && rows.some(x => x.refreshToken === oldRt && String(x.uid) !== uid)) throw new Error('刷新前后的身份不同，已拒绝覆盖');
  return { rows, index, uid };
}
function captureResponse() {
  try {
    const url = $request && $request.url ? String($request.url) : '';
    if (!authUrlAllowed(url) || !$response) { $done({}); return; }
    const responseStatus = Number($response.status || 0);
    if (!(responseStatus >= 200 && responseStatus < 300)) { $done({}); return; }
    const body = typeof $response.body === 'string' ? $response.body : JSON.stringify($response.body || {});
    if (body.length > 524288) { $done({}); return; }
    let json = {};
    try { json = JSON.parse(body || '{}'); } catch (_) { $done({}); return; }
    if (json.code != null && ![0, 200, '0', '200'].includes(json.code)) { $done({}); return; }
    const pair = findTokens(json);
    const oldRt = headerValue($request.headers, 'X-Refresh-Token');
    if (!pair.refreshToken && /\/token\/refresh(?:[?]|$)/.test(url) && tokenKind(oldRt, '') === 'refresh') pair.refreshToken = oldRt;
    if (!pair.refreshToken) { $done({}); return; }
    assertIdle();
    const match = accountFromPair(pair, oldRt);
    if (!match.uid) { $done({}); return; }
    let rows = match.rows;
    const prior = match.index >= 0 ? rows[match.index] : null;
    if (prior && Number(jwtClaims(pair.refreshToken).iat || 0) < Number(jwtClaims(prior.refreshToken).iat || 0)) { $done({}); return; }
    if (prior && prior.refreshToken === pair.refreshToken && (!pair.accessToken || prior.accessToken === pair.accessToken)) { $done({}); return; }
    const rt = pair.refreshToken || (prior && prior.refreshToken) || '';
    const at = pair.accessToken || (prior && prior.accessToken) || '';
    if (!rt) { $done({}); return; }
    const claims = jwtClaims(at || rt);
    validatePair({ accessToken: at, refreshToken: rt });
    const alias = String((prior && prior.alias) || '').trim();
    const entry = Object.assign({}, prior || {}, {
      uid: match.uid, alias: alias, accessToken: at, refreshToken: rt,
      accessExp: Number(claims.exp || 0), capturedAt: Date.now(),
      state: 'ready'
    });
    if (match.index >= 0) rows[match.index] = entry; else rows.push(entry);
    if (!saveAccounts(rows)) { notify('WorkBuddy 多账号', '令牌已捕获但本地保存失败，请检查 Surge 持久化空间。'); $done({}); return; }
    const label = displayName(entry);
    console.log('[WBMulti] credential captured for ' + label + ' id=*' + String(match.uid).slice(-6));
    notify('WorkBuddy 账号已保存', label + ' 已加入本机账号池。令牌未写入日志。');
  } catch (e) { console.log('[WBMulti] capture error: ' + safeText(e && e.message)); }
  $done({});
}

function http(method, url, headers, body, timeout) {
  return new Promise(resolve => {
    const fn = $httpClient[String(method).toLowerCase()];
    if (!fn) { resolve({ error: 'unsupported method', status: 0, data: '' }); return; }
    const options = { url: url, method: method, headers: headers || {}, timeout: timeout || 25,
      'auto-redirect': false, 'auto-cookie': false, insecure: false };
    if (!/^https:\/\/(www\.workbuddy\.cn|copilot\.tencent\.com)\//.test(url)) { resolve({ error: 'untrusted endpoint', status: 0, data: '' }); return; }
    if (runOwner && lockOwner() !== runOwner) { resolve({ error: 'run lock lost', status: 0, data: '' }); return; }
    if (body !== undefined && body !== null) options.body = typeof body === 'string' ? body : JSON.stringify(body);
    fn.call($httpClient, options, (error, response, data) => resolve({
      error: error ? safeText(error) : '', status: response ? Number(response.status || 0) : 0,
      headers: response ? response.headers || {} : {}, data: typeof data === 'string' ? data : ''
    }));
  });
}
function jsonBody(resp) {
  try { return resp.data && typeof resp.data === 'object' ? resp.data : JSON.parse(resp.data || '{}'); }
  catch (_) { return {}; }
}
function apiOK(p) { return p && (p.code === 0 || p.code === '0'); }
function requestId() {
  let tail = '';
  for (let i = 0; i < 5; i++) tail += Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  return Date.now().toString(16).slice(-12).padStart(12, '0') + tail.slice(0, 20);
}
function conversationId() {
  const h = requestId().slice(0, 32).split('');
  h[12] = '4';
  h[16] = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  return h.slice(0, 8).join('') + '-' + h.slice(8, 12).join('') + '-' + h.slice(12, 16).join('') + '-' + h.slice(16, 20).join('') + '-' + h.slice(20).join('');
}
function apiHeaders(rec, token, accept) {
  return {
    'Authorization': 'Bearer ' + token,
    'X-User-Id': rec.uid,
    'Content-Type': 'application/json',
    'Accept': accept || 'application/json, text/plain, */*',
    'Origin': BASE,
    'Referer': BASE + '/profile/growth-center',
    'User-Agent': USER_AGENT
  };
}
async function refreshAccount(rec) {
  if (validatePair(rec) !== String(rec.uid)) throw new Error('本地凭证与账号身份不符，请重新捕获');
  const headers = {
    'X-Refresh-Token': rec.refreshToken,
    'X-Auth-Refresh-Source': 'plugin',
    'X-Domain': 'www.workbuddy.cn',
    'X-Request-ID': requestId(),
    'Content-Type': 'application/json',
    'Accept': 'application/json'
  };
  if (rec.accessToken) headers.Authorization = 'Bearer ' + rec.accessToken;
  if (rec.uid) headers['X-User-Id'] = rec.uid;
  const r = await http('POST', REFRESH_URL, headers, {}, 30);
  if (r.error || r.status < 200 || r.status >= 300) throw new Error('令牌续期 HTTP ' + (r.status || 'network') + ' ' + safeText(r.error));
  const payload = jsonBody(r), d = payload.data || {};
  if (!apiOK(payload) || !d.accessToken) throw new Error('令牌续期失败 code=' + safeText(payload.code) + ' ' + safeText(payload.msg || payload.message));
  const next = { accessToken: d.accessToken, refreshToken: d.refreshToken || rec.refreshToken };
  const uid = validatePair(next);
  if (uid !== String(rec.uid)) throw new Error('续期返回的账号身份与本地账号不匹配');
  const claims = jwtClaims(d.accessToken);
  const candidate = Object.assign({}, rec, next, { accessExp: Number(claims.exp || 0), updatedAt: Date.now(), state: 'ready' });
  if (!saveAccountRecord(candidate)) throw new Error('新令牌写入 Surge 本机存储失败');
  Object.assign(rec, candidate);
  return rec;
}
async function getCheckinStatus(rec) {
  const r = await http('POST', BASE + '/v2/billing/meter/checkin-activity-status',
    apiHeaders(rec, rec.accessToken), {}, 25);
  if (r.error || r.status < 200 || r.status >= 300) throw new Error('签到状态查询 HTTP ' + (r.status || 'network'));
  const p = jsonBody(r), d = p.data || {};
  if (!apiOK(p)) throw new Error('签到状态查询 code=' + safeText(p.code) + ' ' + safeText(p.msg || p.message));
  if (d.active !== false && ![true, false, 0, 1].includes(d.today_checked_in)) throw new Error('签到状态字段未知；未尝试领取');
  return d;
}
function creditResourceBody(now) {
  const begin = new Date(now.getTime()), end = new Date(now.getTime());
  end.setFullYear(end.getFullYear() + 101);
  const format = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' +
    String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
  return { PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
    PackageEndTimeRangeBegin: format(begin), PackageEndTimeRangeEnd: format(end) };
}
function extractCreditAccounts(payload, allowEmpty) {
  if (!payload || payload.code != null && payload.code !== 0 && payload.code !== '0') throw new Error('积分查询业务状态异常');
  const d = payload.data || {};
  const resource = (d.Response && d.Response.Data) || (d.data && d.data.Response && d.data.Response.Data) ||
    (d.data && d.data.data && d.data.data.Response && d.data.data.Response.Data) || null;
  const accounts = (resource && Array.isArray(resource.Accounts) ? resource.Accounts : null) ||
    (Array.isArray(d.accounts) ? d.accounts : null) || (d.data && Array.isArray(d.data.accounts) ? d.data.accounts : null);
  if (!Array.isArray(accounts) || (!allowEmpty && !accounts.length)) throw new Error('积分余额数据为空');
  return accounts;
}
function sumCreditAccounts(accounts) {
  let total = 0;
  for (const account of accounts) {
    if (!account || typeof account !== 'object' || Array.isArray(account)) throw new Error('积分余额字段未知');
    const candidates = [account.CycleCapacityRemainPrecise, account.CycleCapacityRemain,
      account.CapacityRemainPrecise, account.CapacityRemain];
    let value = null;
    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined || typeof candidate === 'boolean') continue;
      const text = String(candidate).trim();
      if (!text) continue;
      const n = Number(text);
      if (Number.isFinite(n) && n >= 0) { value = n; break; }
    }
    if (value === null) throw new Error('积分余额字段未知');
    total += value;
  }
  if (!Number.isFinite(total)) throw new Error('积分余额字段未知');
  return Number(total.toFixed(2));
}
function parseCreditBalance(payload) {
  const accounts = extractCreditAccounts(payload, false);
  return { credits: sumCreditAccounts(accounts), count: accounts.length };
}
async function getCreditBalance(rec) {
  const headers = apiHeaders(rec, rec.accessToken);
  headers['x-client-platform'] = 'web';
  headers.Referer = BASE + '/profile/plans-usage';
  const base = creditResourceBody(new Date()), pageSize = base.PageSize, maxPages = 20;
  let total = 0, count = 0;
  const seenFullPages = Object.create(null);
  for (let page = 1; page <= maxPages; page++) {
    const body = Object.assign({}, base, { PageNumber: page });
    const r = await http('POST', BASE + '/v2/billing/meter/get-user-resource', headers, body, 18);
    if (r.error || r.status < 200 || r.status >= 300) throw new Error('积分余额查询 HTTP ' + (r.status || 'network'));
    const accounts = extractCreditAccounts(jsonBody(r), true);
    if (!accounts.length) {
      if (!count) throw new Error('积分余额数据为空');
      return { credits: Number(total.toFixed(2)), count: count };
    }
    if (accounts.length > pageSize) throw new Error('积分分页返回数量异常；合计不完整');
    if (accounts.length === pageSize) {
      const signature = JSON.stringify(accounts);
      if (seenFullPages[signature]) throw new Error('积分分页重复；合计不完整');
      seenFullPages[signature] = true;
    }
    total += sumCreditAccounts(accounts);
    count += accounts.length;
    if (accounts.length < pageSize) return { credits: Number(total.toFixed(2)), count: count };
  }
  throw new Error('积分分页超过安全上限；合计不完整');
}
function displayCredits(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  return value.toFixed(2).replace(/\.?0+$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function validDayCount(value) {
  if (typeof value !== 'number' && typeof value !== 'string' || String(value).trim() === '') return null;
  const days = Number(value);
  return Number.isSafeInteger(days) && days >= 0 ? days : null;
}
function panelTime(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '—';
  const d = new Date(time), pad = n => String(n).padStart(2, '0');
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
async function doCheckin(rec, state) {
  if (state.active === false) return '活动未开放';
  if (state.today_checked_in === true || state.today_checked_in === 1) return '今日已签到';
  const r = await http('POST', BASE + '/v2/billing/meter/daily-checkin',
    apiHeaders(rec, rec.accessToken), {}, 30);
  if (r.error || r.status < 200 || r.status >= 300) {
    // A timeout can occur after the server accepted the claim; verify before reporting failure.
    try {
      const after = await getCheckinStatus(rec);
      if (after.today_checked_in === true || after.today_checked_in === 1) return '签到成功（回读确认）';
    } catch (_) {}
    throw new Error('签到请求失败 HTTP ' + (r.status || 'network') + ' ' + safeText(r.error));
  }
  const p = jsonBody(r);
  if (apiOK(p)) {
    const rawCredit = p.data && p.data.credit;
    const reward = typeof rawCredit === 'number' ? rawCredit : (typeof rawCredit === 'string' && rawCredit.trim() ? Number(rawCredit) : NaN);
    if (Number.isFinite(reward) && reward >= 0) {
      rec.lastCheckinCredit = reward;
      rec.lastCheckinCreditAt = Date.now();
      rec.lastCheckinCreditPending = p.data.credit_delayed === true;
    }
    return '签到成功' + (rawCredit != null ? ' +' + rawCredit : '') + (p.data && p.data.credit_delayed === true ? '（积分待入账）' : '');
  }
  // Nonzero codes/messages never prove a check-in: verify the status instead.
  // Check state before treating a nonzero response as failure.
  try {
    const after = await getCheckinStatus(rec);
    if (after.today_checked_in === true || after.today_checked_in === 1) return '今日已签到（回读确认）';
  } catch (_) {}
  throw new Error('签到失败 code=' + safeText(p.code) + ' ' + safeText(p.msg || p.message));
}
function beijingDate() { return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10); }
function heatmapScore(data) {
  const d = data && data.data || {};
  const today = typeof d.today === 'object' ? String(d.today.date || '').slice(0, 10) : String(d.today || '').slice(0, 10);
  const day = today || beijingDate();
  if (day !== beijingDate() || !Array.isArray(d.cells)) return null;
  for (const cell of d.cells) {
    if (!cell || String(cell.date || '').slice(0, 10) !== day) continue;
    if (cell.score == null || typeof cell.score === 'boolean' || String(cell.score).trim() === '') return null;
    const score = Number(cell.score);
    if (Number.isFinite(score) && score >= 0) return score;
  }
  return null;
}
async function getHeatmap(rec) {
  const r = await http('GET', BASE + '/activity/growth/heatmap', apiHeaders(rec, rec.accessToken), null, 25);
  if (r.error || r.status < 200 || r.status >= 300) throw new Error('热力图查询 HTTP ' + (r.status || 'network'));
  const p = jsonBody(r);
  if (!apiOK(p)) throw new Error('热力图业务查询失败');
  const score = heatmapScore(p);
  if (score === null) throw new Error('今日热力图未知；未发送对话，等待下轮查询');
  return score;
}
function parseSse(body) {
  let text = '', messageId = '', done = false, error = false;
  for (const line of String(body || '').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (raw === '[DONE]' || raw === '[完成]' || raw === '[✅完成]') { done = true; continue; }
    try {
      const x = JSON.parse(raw);
      if (x.error || x.code != null && x.code !== 0 && x.code !== '0') error = true;
      if (!messageId && x.id) messageId = String(x.id);
      for (const c of (Array.isArray(x.choices) ? x.choices : [])) {
        if (c.delta && typeof c.delta.content === 'string') text += c.delta.content;
        if (c.finish_reason === 'stop') done = true;
      }
    } catch (_) { /* Ignore non-JSON SSE metadata; it is not a success signal. */ }
  }
  return { text: text, messageId: messageId, done: done, error: error };
}
async function sendRealChat(rec) {
  const name = 'activity-' + requestId().slice(-8);
  const create = await http('POST', BASE + '/console/webchat/conversations',
    apiHeaders(rec, rec.accessToken), { name: name }, 25);
  if (create.error || create.status < 200 || create.status >= 300) throw new Error('真实对话会话创建失败 HTTP ' + (create.status || 'network'));
  const created = jsonBody(create), cd = created.data || {};
  const conv = String(cd.conversationId || '');
  if (!apiOK(created) || !conv) throw new Error('真实对话未返回 conversationId');
  let finished = false, result = { text: '', messageId: '', done: false };
  try {
    const headers = apiHeaders(rec, rec.accessToken, 'text/event-stream');
    const chat = await http('POST', BASE + '/console/chat/completions', headers,
      { messages: [{ role: 'user', content: CHAT_TEXT }], model: CHAT_MODEL, stream: true, conversationId: conv }, HTTP_TIMEOUT);
    if (chat.error || chat.status < 200 || chat.status >= 300) throw new Error('真实对话请求 HTTP ' + (chat.status || 'network'));
    result = parseSse(chat.data);
    finished = result.done && !!result.text.trim() && !result.error;
    if (!finished) throw new Error('真实对话结果不完整或含错误；当天不自动重发');
  } finally {
    const headers = apiHeaders(rec, rec.accessToken);
    await http('POST', BASE + '/console/webchat/conversations/' + encodeURIComponent(conv) + '/stop', headers, {}, 15);
    if (!finished) await http('POST', BASE + '/console/webchat/conversations/' + encodeURIComponent(conv) + '/delete', headers, {}, 15);
  }
  return result;
}
async function growthActivity(rec) {
  const today = beijingDate();
  const before = await getHeatmap(rec);
  if (before > 0) { rec.activityDate = today; return '今日活跃已点亮'; }
  if (rec.activityAttemptDate === today) return '今日已尝试活跃对话；为避免重复模型调用已跳过';
  // Record before sending: a timeout may arrive after the service accepted the request.
  rec.activityAttemptDate = today;
  if (!saveAccountRecord(rec)) throw new Error('无法保存今日尝试标记，为避免重复模型调用本次跳过');
  const chat = await sendRealChat(rec);
  await new Promise(resolve => setTimeout(resolve, 3000));
  const after = await getHeatmap(rec);
  if (after > 0) { rec.activityDate = today; return '真实对话已发送，活跃已点亮'; }
  return '真实对话已发送，热力图尚未确认' + (chat.messageId ? '（已收到会话回执）' : '');
}
async function readStreakRewards(rec) {
  const r = await http('GET', BASE + '/activity/growth/streak', apiHeaders(rec, rec.accessToken), null, 25);
  if (r.error || r.status < 200 || r.status >= 300) {
    rec.growthQueryFailed = true;
    rec.growthRewardsQueryFailed = true;
    return '成长连签与奖励暂不可读';
  }
  const p = jsonBody(r), d = p.data || {}, streak = d.streak || {}, rs = d.redemption_status || {};
  if (!apiOK(p)) {
    rec.growthQueryFailed = true;
    rec.growthRewardsQueryFailed = true;
    return '成长连签与奖励暂不可读';
  }
  const days = validDayCount(streak.days);
  if (days === null) {
    rec.growthQueryFailed = true;
    rec.growthRewardsQueryFailed = true;
    return '成长连签数据未知；奖励状态不可确认';
  }
  rec.growthQueryFailed = false;
  rec.growthDays = days;
  rec.growthFetchedAt = Date.now();
  const tiers = ['7d', '14d', '28d'];
  const knownStatuses = ['available', 'claimable', 'completed', 'unlocked', 'locked', 'claimed', 'redeemed', 'unavailable', 'not_available'];
  const rewardsKnown = !!rs && typeof rs === 'object' && !Array.isArray(rs) &&
    tiers.every(t => typeof rs['tier_' + t + '_status'] === 'string' && knownStatuses.includes(rs['tier_' + t + '_status']));
  if (!rewardsKnown) {
    rec.growthRewardsQueryFailed = true;
    return '成长活跃连签 ' + days + ' 天；奖励状态未知';
  }
  const available = tiers.filter(t => rs['tier_' + t + '_status'] === 'available');
  rec.growthRewardsKnown = true;
  rec.availableRewards = available;
  rec.growthRewardsQueryFailed = false;
  rec.growthRewardsFetchedAt = Date.now();
  return '成长活跃连签 ' + days + ' 天' +
    (available.length ? '；可手动领取 ' + available.join('/') : '；暂无可手动领取奖励');
}
function saveAccountRecord(rec) {
  const rows = loadAccounts(), i = rows.findIndex(x => String(x.uid) === String(rec.uid));
  if (i < 0) throw new Error('账号已被移除，已拒绝重新写回');
  rows[i] = rec;
  return saveAccounts(rows);
}

async function runOneAccount(rec) {
  const label = displayName(rec);
  const rows = [];
  let refreshed = false;
  try {
    await refreshAccount(rec); // Persist rotated RT immediately before any other API call.
    refreshed = true;
    let status;
    try { status = await getCheckinStatus(rec); }
    catch (e) { rec.checkinQueryFailed = true; throw e; }
    rec.checkinQueryFailed = false;
    rec.checkinClaimFailed = false;
    // Save the freshly-read pre-claim state first so a later claim error cannot leave an old success displayed.
    rec.checkinDate = beijingDate();
    rec.checkinStatus = status.today_checked_in === true || status.today_checked_in === 1 ? '今日已签到'
      : status.active === false ? '活动未开放' : '今日未签到';
    let checkin;
    try { checkin = await doCheckin(rec, status); }
    catch (e) { rec.checkinClaimFailed = true; throw e; }
    rec.checkinStatus = checkin;
    rows.push(checkin);
    try {
      const latest = await getCheckinStatus(rec);
      const days = validDayCount(latest.streak_days);
      if (days !== null) {
        rec.checkinDays = days;
        rec.checkinFetchedAt = Date.now();
        rec.checkinStreakQueryFailed = false;
      } else rec.checkinStreakQueryFailed = true;
      rec.checkinQueryFailed = false;
      if (days !== null) rows.push('普通签到连签 ' + days + ' 天');
    } catch (_) {
      rec.checkinStreakQueryFailed = true;
      /* The preceding confirmed outcome is retained; this query is display only. */
    }
    try {
      const balance = await getCreditBalance(rec);
      rec.credits = balance.credits;
      rec.creditUnlimited = false;
      rec.creditsFetchedAt = Date.now();
      rec.creditQueryAttemptAt = rec.creditsFetchedAt;
      rec.creditFetchFailed = false;
    } catch (_) {
      rec.creditQueryAttemptAt = Date.now();
      rec.creditFetchFailed = true;
    }
    let active = '';
    try { active = await growthActivity(rec); }
    catch (e) { active = '成长活跃对话失败：' + safeText(e && e.message); }
    rows.push(active);
    try { rows.push(await readStreakRewards(rec)); }
    catch (e) {
      rec.growthQueryFailed = true;
      rec.growthRewardsQueryFailed = true;
      rows.push('奖励状态查询失败：' + safeText(e && e.message));
    }
    rec.lastRunAt = Date.now();
    rec.lastResult = rows.join('；');
    rec.state = 'ready';
  } catch (e) {
    rec.lastRunAt = Date.now();
    rec.lastResult = '失败：' + safeText(e && e.message);
    rec.state = 'error';
    rows.push(rec.lastResult);
  }
  // Never overwrite the vault with an old snapshot if refresh/rotation was not persisted.
  if (refreshed && !saveAccountRecord(rec)) throw new Error('运行结果写入失败；令牌或尝试标记以此前已保存值为准');
  console.log('[WBMulti] ' + label + ': ' + rows.join('；'));
  return label + '：' + rows.join('；');
}
async function runAll() {
  if (activeLock()) {
    const msg = '已有任务运行或上轮未正常结束；本次跳过。异常终止后最长等35分钟自动解锁。';
    notify('WorkBuddy 多账号签到', msg);
    return msg;
  }
  const now = Date.now(), owner = requestId();
  if (!storeWrite(JSON.stringify({ owner: owner, started: now }), LOCK_KEY)) throw new Error('无法保存运行锁，未执行任务');
  runOwner = owner;
  try {
    // Surge persistentStore has no atomic compare-and-swap: this stagger+recheck is best effort.
    // Do not start manual/cron tasks simultaneously or run multiple installed copies.
    await new Promise(resolve => setTimeout(resolve, 250 + Math.floor(Math.random() * 250)));
    if (lockOwner() !== owner) throw new Error('运行锁竞争，本轮已放弃');
    const accounts = loadAccounts().sort((a, b) => String(a.uid).localeCompare(String(b.uid)));
    if (!accounts.length) {
      const msg = '账号池为空。先临时开启捕获模块在 Safari 登录，或通过快捷指令本机导入自己的 AT/RT。';
      notify('WorkBuddy 多账号签到', msg);
      return msg;
    }
    const n = accounts.length;
    const storedCursor = Number(storeRead(CURSOR_KEY) || 0);
    const start = Number.isFinite(storedCursor) && storedCursor >= 0 ? Math.floor(storedCursor) % n : 0;
    const summaries = [];
    const limit = Math.min(n, MAX_PER_RUN);
    for (let i = 0; i < limit; i++) {
      if (Date.now() - now > RUN_BUDGET_MS || lockOwner() !== owner) break;
      const index = (start + i) % n;
      // Advance before a request so a system termination does not starve later accounts forever.
      if (!storeWrite(String((index + 1) % n), CURSOR_KEY)) throw new Error('轮询游标保存失败，已停止');
      summaries.push(await runOneAccount(accounts[index]));
      if (i + 1 < limit) await new Promise(resolve => setTimeout(resolve, 1200));
    }
    const tail = summaries.length < n ? '\n本轮处理 ' + summaries.length + '/' + n + ' 个账号；下轮从游标续跑。' : '';
    const body = (summaries.join('\n') + tail).slice(0, 3500);
    notify('WorkBuddy 多账号轮询完成', body);
    return body;
  } finally {
    if (lockOwner() === owner) storeWrite(null, LOCK_KEY);
    runOwner = '';
  }
}
async function refreshPanelData() {
  if (activeLock()) {
    const msg = '另一个账号任务正在运行；本次只读刷新跳过。';
    notify('WorkBuddy 状态刷新', msg);
    return msg;
  }
  const now = Date.now(), owner = requestId();
  if (!storeWrite(JSON.stringify({ owner: owner, started: now }), LOCK_KEY)) throw new Error('无法保存运行锁，未执行状态刷新');
  runOwner = owner;
  try {
    await new Promise(resolve => setTimeout(resolve, 250 + Math.floor(Math.random() * 250)));
    if (lockOwner() !== owner) throw new Error('运行锁竞争，状态刷新已放弃');
    const accounts = loadAccounts().sort((a, b) => String(a.uid).localeCompare(String(b.uid)));
    if (!accounts.length) { notify('WorkBuddy 状态刷新', '账号池为空。'); return '账号池为空。'; }
    const n = accounts.length;
    const storedCursor = Number(storeRead(CURSOR_KEY) || 0);
    const start = Number.isFinite(storedCursor) && storedCursor >= 0 ? Math.floor(storedCursor) % n : 0;
    const limit = Math.min(n, MAX_PER_RUN), results = [];
    for (let i = 0; i < limit; i++) {
      if (Date.now() - now > RUN_BUDGET_MS || lockOwner() !== owner) break;
      const index = (start + i) % n, rec = accounts[index];
      if (!storeWrite(String((index + 1) % n), CURSOR_KEY)) throw new Error('状态刷新游标保存失败，已停止');
      try {
        const status = await getCheckinStatus(rec);
        rec.checkinDate = beijingDate();
        rec.checkinStatus = status.today_checked_in === true || status.today_checked_in === 1 ? '今日已签到'
          : status.active === false ? '活动未开放' : '今日未签到';
        rec.checkinClaimFailed = false;
        const days = validDayCount(status.streak_days);
        if (days !== null) {
          rec.checkinDays = days;
          rec.checkinFetchedAt = Date.now();
          rec.checkinStreakQueryFailed = false;
        } else rec.checkinStreakQueryFailed = true;
        rec.checkinQueryFailed = false;
      } catch (_) {
        rec.checkinQueryFailed = true;
        rec.checkinStreakQueryFailed = true;
      }
      try {
        const balance = await getCreditBalance(rec);
        rec.credits = balance.credits;
        rec.creditUnlimited = false;
        rec.creditsFetchedAt = Date.now();
        rec.creditQueryAttemptAt = rec.creditsFetchedAt;
        rec.creditFetchFailed = false;
      } catch (_) {
        rec.creditQueryAttemptAt = Date.now();
        rec.creditFetchFailed = true;
      }
      try { await readStreakRewards(rec); }
      catch (_) {
        rec.growthQueryFailed = true;
        rec.growthRewardsQueryFailed = true;
      }
      rec.statusReadAt = Date.now();
      rec.statusReadFailed = rec.checkinQueryFailed === true && rec.creditFetchFailed === true && rec.growthQueryFailed === true;
      if (!saveAccountRecord(rec)) throw new Error('状态刷新结果写入失败');
      results.push(displayName(rec) + '：' + (rec.statusReadFailed ? '查询暂不可用' : '状态已更新'));
    }
    const tail = limit < n ? '\n本轮只读刷新 ' + limit + '/' + n + ' 个账号；再次运行以刷新后续账号。' : '';
    const body = (results.join('\n') + tail).slice(0, 3500);
    notify('WorkBuddy 状态刷新完成', body);
    return body;
  } finally {
    if (lockOwner() === owner) storeWrite(null, LOCK_KEY);
    runOwner = '';
  }
}
function panelAccessFresh(rec) {
  try {
    const exp = Number(jwtClaims(rec.accessToken).exp || 0);
    return exp > Date.now() / 1000 + 60;
  } catch (_) { return false; }
}
async function refreshPanelCredits() {
  if (activeLock()) return '已有任务运行；本次只读积分刷新跳过。';
  const now = Date.now(), owner = requestId();
  if (!storeWrite(JSON.stringify({ owner: owner, started: now }), LOCK_KEY)) throw new Error('无法保存运行锁，未刷新积分');
  runOwner = owner;
  try {
    const accounts = loadAccounts().sort((a, b) => String(a.uid).localeCompare(String(b.uid)));
    const limit = Math.min(accounts.length, MAX_PER_RUN);
    let updated = 0, failed = 0;
    for (let i = 0; i < limit; i++) {
      if (lockOwner() !== owner) throw new Error('运行锁竞争，积分刷新已放弃');
      const rec = accounts[i];
      try {
        if (!panelAccessFresh(rec)) await refreshAccount(rec);
        const balance = await getCreditBalance(rec);
        rec.credits = balance.credits;
        rec.creditUnlimited = false;
        rec.creditsFetchedAt = Date.now();
        rec.creditQueryAttemptAt = rec.creditsFetchedAt;
        rec.creditFetchFailed = false;
        updated++;
      } catch (_) {
        rec.creditQueryAttemptAt = Date.now();
        rec.creditFetchFailed = true;
        failed++;
      }
      if (!saveAccountRecord(rec)) throw new Error('积分刷新结果写入失败');
    }
    const tail = limit < accounts.length ? '；本次刷新 ' + limit + '/' + accounts.length + ' 个账号' : '';
    return '积分已刷新 ' + updated + '/' + limit + (failed ? '；失败 ' + failed : '') + tail;
  } finally {
    if (lockOwner() === owner) storeWrite(null, LOCK_KEY);
    runOwner = '';
  }
}
function panelClock(value) {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return '—';
  const d = new Date(time), pad = n => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function panelName(value) {
  const text = safeText(value).trim() || '未命名账号';
  return text.length > 16 ? text.slice(0, 15) + '…' : text;
}
function panelCheckinStatus(rec, today) {
  if (rec.checkinDate === today) {
    if (rec.checkinClaimFailed) return '领取失败';
    const raw = safeText(rec.checkinStatus || '已查询');
    let status = /今日已签到|签到成功/.test(raw) ? '今日已签'
      : /今日未签到/.test(raw) ? '未签到'
      : /活动未开放/.test(raw) ? '未开放'
      : /尚未查询|待今日刷新/.test(raw) ? '待刷新'
      : /暂不可读/.test(raw) ? '不可读' : raw;
    return status + (rec.checkinQueryFailed ? '*' : '');
  }
  if (rec.checkinQueryFailed) return '不可读';
  return rec.checkinDate ? '待刷新' : '未查询';
}
function panelLatestTime(rec) {
  return [rec.lastRunAt, rec.statusReadAt, rec.creditsFetchedAt, rec.checkinFetchedAt,
    rec.growthFetchedAt, rec.lastCheckinCreditAt].reduce((max, value) => Math.max(max, Number(value) || 0), 0);
}
function panelGrowthValue(rec, today) {
  const days = validDayCount(rec.growthDays);
  if (rec.growthQueryFailed) return days === null ? '不可读' : Number(days) + '天*';
  if (days === null) return '未查询';
  const task = rec.activityDate === today ? '已活跃'
    : rec.activityAttemptDate === today ? '已尝试' : '待活跃';
  return Number(days) + '天·' + task;
}
function panelResult() {
  const rows = loadAccounts();
  if (!rows.length) return { title: 'WorkBuddy 多账号', content: '暂无账号\n请先通过本机导入或登录捕获添加账号。', style: 'info', icon: 'person.2' };
  rows.sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const today = beijingDate();
  const checked = rows.filter(r => r.checkinDate === today && r.checkinQueryFailed !== true && /^(今日已签到|签到成功)/.test(String(r.checkinStatus || ''))).length;
  const errors = rows.filter(r => r.state === 'error' || r.statusReadFailed === true).length;
  const firstRun = rows.filter(r => !Number(r.lastRunAt || 0)).length;
  const balanceRows = rows.filter(r => r.creditUnlimited === true || typeof r.credits === 'number' && Number.isFinite(r.credits) && r.credits >= 0);
  const staleBalanceCount = balanceRows.filter(r => r.creditFetchFailed === true).length;
  const finiteBalances = balanceRows.filter(r => r.creditUnlimited !== true);
  const unlimitedCount = rows.filter(r => r.creditUnlimited === true).length;
  const sum = finiteBalances.reduce((total, r) => total + r.credits, 0);
  const balanceValue = finiteBalances.length ? displayCredits(sum)
    : unlimitedCount ? '不限量' : rows.some(r => r.creditFetchFailed) ? '查询失败' : '待查询';
  const balanceSummary = '💰 积分 ' + balanceValue + '｜缓存 ' + balanceRows.length + '/' + rows.length
    + (staleBalanceCount ? '｜旧缓存 ' + staleBalanceCount : '')
    + (unlimitedCount && finiteBalances.length ? '｜不限 ' + unlimitedCount : '');
  const latestCredit = rows.reduce((max, r) => Math.max(max, Number(r.creditsFetchedAt || r.creditQueryAttemptAt || 0)), 0);
  const hasStale = rows.some(r => r.creditFetchFailed || r.checkinQueryFailed || r.checkinStreakQueryFailed || r.growthQueryFailed || r.growthRewardsQueryFailed);
  const header = [
    '📊 今日概览｜' + rows.length + ' 个账号',
    '✅ 签到 ' + checked + '/' + rows.length + '｜异常 ' + errors + '｜待轮询 ' + firstRun,
    balanceSummary,
    '🕒 积分更新 ' + (latestCredit ? panelClock(latestCredit) : '待首次查询') + (hasStale ? '｜*旧缓存' : '')
  ];
  const blocks = [];
  let shown = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const name = panelName(displayName(r));
    const marker = r.state === 'error' || r.statusReadFailed ? '🔴' : Number(r.lastRunAt || r.statusReadAt || 0) ? '🟢' : '⚪️';
    const checkin = panelCheckinStatus(r, today);
    const checkinStreak = validDayCount(r.checkinDays) !== null
      ? Number(r.checkinDays) + '天' + (r.checkinStreakQueryFailed ? '*' : '') : r.checkinStreakQueryFailed ? '未知*' : '—';
    const growthStreak = panelGrowthValue(r, today);
    const rewardCached = r.growthRewardsKnown === true && Number(r.growthRewardsFetchedAt || 0) > 0;
    const rewardBase = Array.isArray(r.availableRewards) && r.availableRewards.length
      ? r.availableRewards.map(x => safeText(String(x).replace(/d$/i, '天'))).join('/') + '可领' : '—';
    const growthReward = rewardCached
      ? r.growthRewardsQueryFailed
        ? (rewardBase === '—' ? '未知*' : rewardBase + '*')
        : rewardBase
      : r.growthRewardsQueryFailed ? '不可读' : '未查询';
    let credit = r.creditUnlimited === true ? '不限量' : displayCredits(r.credits);
    if (credit === '—') credit = r.creditFetchFailed ? '查询失败' : '待查询';
    const recentReward = typeof r.lastCheckinCredit === 'number' && Number.isFinite(r.lastCheckinCredit)
      ? '+' + displayCredits(r.lastCheckinCredit) + (r.lastCheckinCreditPending ? '待入' : '') : '';
    const creditTimestamp = Number(r.creditsFetchedAt || r.creditQueryAttemptAt || 0);
    const updated = creditTimestamp ? panelClock(creditTimestamp) : '未查询';
    const block = String(i + 1).padStart(2, '0') + ' ' + marker + ' ' + name + '\n' +
      '积分 ' + credit + '｜' + checkin + '\n' +
      '普通 ' + checkinStreak + '｜成长 ' + growthStreak + '\n' +
      '奖励 ' + growthReward + (recentReward ? '｜最近 ' + recentReward : '') + '｜更新 ' + updated;
    const candidate = header.join('\n') + '\n\n' + blocks.concat([block]).join('\n');
    const reserve = rows.length - i - 1 > 0 ? '\n\n… 还有 ' + (rows.length - i - 1) + ' 个账号' : '';
    if ((candidate + reserve).length > 3300) break;
    blocks.push(block);
    shown++;
  }
  let content = header.join('\n');
  if (blocks.length) content += '\n\n' + blocks.join('\n');
  if (shown < rows.length) content += '\n\n… 还有 ' + (rows.length - shown) + ' 个账号未显示';
  return { title: 'WorkBuddy 账户看板 · ' + rows.length, content: content.slice(0, 3500), style: 'info', icon: 'person.2' };
}
function commandText() {
  try { if (typeof $argument !== 'undefined' && $argument) return String($argument).trim(); } catch (_) {}
  return '';
}
function intentText() {
  try { if (typeof $intent !== 'undefined' && $intent && $intent.parameter != null) return String($intent.parameter).trim(); } catch (_) {}
  return '';
}
function matchAccount(rows, selector) {
  const s = String(selector || '').trim();
  if (s.length < 6) return null;
  const hits = rows.map((r, i) => ({ r: r, i: i })).filter(x => String(x.r.uid) === s || String(x.r.uid).endsWith(s) || displayName(x.r) === s);
  return hits.length === 1 ? hits[0] : null;
}
function importAccounts(text) {
  assertIdle();
  let items;
  try { items = JSON.parse(text); } catch (_) { throw new Error('导入 JSON 无效；原账号池未更改'); }
  if (!Array.isArray(items)) items = [items];
  if (!items.length || items.length > 100) throw new Error('一次导入需1到100个账号');
  const rows = loadAccounts();
  for (const item of items) {
    if (!item || typeof item !== 'object') throw new Error('导入账号格式错误');
    const pair = { accessToken: String(item.accessToken || item.access_token || '').trim().replace(/^Bearer\s+/i, ''),
      refreshToken: String(item.refreshToken || item.refresh_token || '').trim() };
    const uid = validatePair(pair);
    const index = rows.findIndex(r => r.uid === uid), prior = index >= 0 ? rows[index] : {};
    if (Number(jwtClaims(pair.refreshToken).iat || 0) < Number(jwtClaims(prior.refreshToken).iat || 0)) throw new Error('导入中含旧令牌；原账号池未更改');
    const alias = String(item.alias || prior.alias || '').trim();
    if (alias.length > 32) throw new Error('别名最多32字符');
    const rec = Object.assign({}, prior, pair, { uid: uid, alias: alias, capturedAt: Date.now(), state: 'ready' });
    if (index >= 0) rows[index] = rec; else rows.push(rec);
  }
  if (!saveAccounts(rows)) throw new Error('账号池保存失败；请检查 Surge 本机存储');
  notify('WorkBuddy 本机导入成功', items.length + '条记录已处理；当前共' + rows.length + '个账号。令牌未写入脚本日志。');
}
function manageAccounts(command) {
  if (command.startsWith('import:')) { importAccounts(command.slice(7)); return; }
  const parts = String(command || '').split(':');
  const action = (parts.shift() || '').toLowerCase();
  const rows = loadAccounts();
  if (action === 'list' || action === 'control' || action === 'help' || !action) {
    const summary = panelResult().content || '暂无账号。';
    notify('账号管理指令', '移除：remove:<完整UID或唯一后缀>\n改名：rename:<完整UID或唯一后缀>:新别名\n\n' + summary);
    return;
  }
  if (action === 'remove') {
    assertIdle();
    const hit = matchAccount(rows, parts.join(':'));
    if (!hit) { notify('移除未执行', '找不到唯一匹配账号。先运行 list 查看 UID 后缀。'); return; }
    const label = displayName(hit.r);
    rows.splice(hit.i, 1);
    if (!saveAccounts(rows)) throw new Error('账号移除保存失败；未确认成功');
    notify('账号已从 Surge 本机删除', label + '。这不会注销 WorkBuddy 服务端登录。');
    return;
  }
  if (action === 'rename') {
    assertIdle();
    const selector = parts.shift() || '', alias = parts.join(':').trim();
    const hit = matchAccount(rows, selector);
    if (!hit || !alias || alias.length > 32) { notify('改名未执行', '格式：rename:<唯一UID后缀>:新别名（最多32字符）。'); return; }
    hit.r.alias = alias;
    if (!saveAccounts(rows)) throw new Error('别名写入失败；未确认成功');
    notify('账号别名已更新', alias);
    return;
  }
  notify('未知管理指令', '支持 list、remove:<UID>、rename:<UID>:别名。');
}
function notifyOnlyMissing() { notify('WorkBuddy 多账号', '未识别运行模式；可运行定时签到、手动脚本或账号管理脚本。'); }

(async function main() {
  try {
    // HTTP response rewrite for browser-based login / token refresh capture.
    if (typeof $response !== 'undefined' && $response) { captureResponse(); return; }
    const trigger = typeof $trigger !== 'undefined' ? String($trigger) : '';
    const arg = commandText();
    const parameter = trigger === 'intent' ? intentText() : '';
    const isPanelTrigger = trigger === 'button' || trigger === 'auto-interval' || arg === 'panel' || (typeof $input !== 'undefined' && $input && $input.purpose === 'panel');
    if (isPanelTrigger) {
      try { await refreshPanelCredits(); }
      catch (e) { console.log('[WBMulti] panel credit refresh: ' + safeText(e && e.message)); }
      const result = panelResult();
      $done(result);
      return;
    }
    if (arg === 'import') {
      if (!parameter) throw new Error('请从快捷指令调用本机导入脚本，并把账号 JSON 作为参数传入；不要把令牌写进脚本或模块');
      importAccounts(parameter);
      $done();
      return;
    }
    if (arg === 'refresh') {
      if (parameter) throw new Error('只读状态刷新不接收额外参数');
      const result = await refreshPanelData();
      $done(panelResult());
      return;
    }
    if (arg === 'run' || typeof $script !== 'undefined' && $script && $script.type === 'cron') {
      if (parameter && parameter !== 'run') throw new Error('立即轮询脚本不接收管理或账号 JSON 参数；请选账号管理或本机导入脚本');
      await runAll();
      $done();
      return;
    }
    if (arg === 'control' || arg === 'list' || /^(remove|rename):/i.test(arg) || trigger === 'intent') {
      manageAccounts(trigger === 'intent' && (arg === 'control' || !arg) ? (parameter || 'list') : arg);
      $done();
      return;
    }
    notifyOnlyMissing();
    $done();
  } catch (e) {
    console.log('[WBMulti] fatal: ' + safeText(e && e.message));
    notify('WorkBuddy 多账号异常', safeText(e && e.message));
    $done();
  }
})();
