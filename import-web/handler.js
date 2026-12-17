/* Request handler: all matching requests return a response; never pass through. */
(function handleRequest() {
  const ORIGIN = 'http://198.51.100.1';
  const SESSION_KEY = 'wbm.webimport.sessions.v1';
  const TTL = 5 * 60 * 1000;
  let completed = false;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function header(name) {
    const h = $request.headers || {};
    const key = Object.keys(h).find(k => k.toLowerCase() === name.toLowerCase());
    return key ? String(h[key]).trim() : '';
  }
  function reply(status, body, contentType = 'application/json; charset=utf-8') {
    completed = true;
    $done({ response: { status, headers: {
      'Content-Type': contentType, 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer', 'X-WB-Local-Import': '1',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; child-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    }, body: typeof body === 'string' ? body : JSON.stringify(body) } });
  }
  function error(status, code, message) { reply(status, { ok: false, code, message }); }
  function encode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
  function decode(value, limit) {
    if (typeof value !== 'string' || value.length > Math.ceil(limit / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw new Error('encoding');
    const binary = atob(value), bytes = new Uint8Array(binary.length);
    if (binary.length > limit || encode(Uint8Array.from(binary, c => c.charCodeAt(0))) !== value) throw new Error('encoding');
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function random(n) {
    if (!self.crypto || typeof self.crypto.getRandomValues !== 'function') throw new Error('random');
    const bytes = new Uint8Array(n); self.crypto.getRandomValues(bytes); return bytes;
  }
  function sessions() {
    const raw = $persistentStore.read(SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('sessions');
    return parsed.filter(s => s && typeof s.id === 'string' && Number(s.expires) > Date.now() && Number(s.expires) <= Date.now() + TTL && typeof s.cap === 'string' && typeof s.secretKey === 'string');
  }
  function saveSessions(value) {
    const serialized = value.length ? JSON.stringify(value) : null;
    if ($persistentStore.write(serialized, SESSION_KEY) !== true || $persistentStore.read(SESSION_KEY) !== serialized) throw new Error('session write');
  }
  function authorize(action) {
    return header('Origin') === ORIGIN && header('X-WB-Action') === action && /^application\/json(?:\s*;|$)/i.test(header('Content-Type'));
  }
  try {
    if (typeof $request === 'undefined' || !$request) { error(400, 'mode', '请在 Safari 打开本机导入地址，不要在脚本编辑器执行此文件。'); return; }
    const url = new URL($request.url);
    const host = header('Host').toLowerCase();
    if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash || host && host !== '198.51.100.1' && host !== '198.51.100.1:80') {
      error(403, 'address', '本机入口地址不匹配，已拒绝处理。'); return;
    }
    if (header('Sec-Fetch-Site') === 'cross-site' || header('Origin') && header('Origin') !== ORIGIN) {
      error(403, 'origin', '禁止其他网页调用此导入入口。'); return;
    }
    const method = String($request.method || 'GET').toUpperCase(), route = url.pathname;
    if (method === 'GET' && (route === '/' || route === '/nacl.js' || route === '/app.js' || route === '/workdaddy.js' || route === '/workdaddy-worker.js')) {
      const resources = { '/': [WB_IMPORT_HTML, 'text/html; charset=utf-8'], '/nacl.js': [WB_IMPORT_NACL, 'application/javascript; charset=utf-8'], '/app.js': [WB_IMPORT_CLIENT, 'application/javascript; charset=utf-8'], '/workdaddy.js': [WB_IMPORT_WORKDADDY, 'application/javascript; charset=utf-8'], '/workdaddy-worker.js': [WB_IMPORT_WORKDADDY_WORKER, 'application/javascript; charset=utf-8'] };
      reply(200, resources[route][0], resources[route][1]); return;
    }
    if (method === 'GET' && route === '/favicon.ico') { reply(204, '', 'image/x-icon'); return; }
    if (method !== 'POST' || !['/api/session', '/api/import'].includes(route)) { error(404, 'route', '不支持的本机路径或请求方法。'); return; }
    const body = $request.body;
    if (typeof body !== 'string' || body.length > 720896) { error(413, 'size', '请求为空或超过大小限制。'); return; }
    if (route === '/api/session') {
      if (!authorize('open') || body !== '{}') { error(403, 'session', '会话检查失败，请刷新本机页面。'); return; }
      const entries = sessions();
      if (entries.length >= 4) { saveSessions(entries); error(429, 'limit', '打开的导入会话较多，请关闭多余页面，5分钟后重试。'); return; }
      const secret = random(32), pair = nacl.box.keyPair.fromSecretKey(secret), idBytes = random(24);
      const id = Array.from(idBytes, b => b.toString(16).padStart(2, '0')).join('');
      const cap = encode(random(32));
      entries.push({ id, cap, secretKey: encode(secret), expires: Date.now() + TTL });
      saveSessions(entries); secret.fill(0); pair.secretKey.fill(0);
      reply(200, { ok: true, id, cap, publicKey: encode(pair.publicKey), expiresIn: 300 }); return;
    }
    if (!authorize('import')) { error(403, 'origin', '来源或内容类型不符合要求，未导入账号。'); return; }
    let envelope;
    try { envelope = JSON.parse(body); } catch (_) { error(400, 'envelope', '加密数据无效，未导入账号。'); return; }
    if (!envelope || Array.isArray(envelope) || envelope.v !== 1 || typeof envelope.id !== 'string' || !/^[a-f0-9]{48}$/.test(envelope.id) || Object.keys(envelope).sort().join(',') !== 'box,cap,id,nonce,publicKey,v') {
      error(400, 'envelope', '仅接受本机网页生成的加密数据，不接受明文账号。'); return;
    }
    const entries = sessions(), index = entries.findIndex(s => s.id === envelope.id);
    if (index < 0) { saveSessions(entries); error(403, 'expired', '会话已使用或过期。请重新选择文件。'); return; }
    const session = entries[index];
    let cap;
    try { cap = decode(envelope.cap, 32); } catch (_) { error(403, 'capability', '会话校验失败。'); return; }
    if (cap.length !== 32 || !nacl.verify(cap, decode(session.cap, 32))) { error(403, 'capability', '会话校验失败。'); return; }
    // Consume capability before decrypting or touching the account pool. Never auto-retry a POST.
    entries.splice(index, 1); saveSessions(entries);
    let secret, opened;
    try {
      secret = decode(session.secretKey, 32);
      const publicKey = decode(envelope.publicKey, 32), nonce = decode(envelope.nonce, 24), box = decode(envelope.box, 524304);
      if (secret.length !== 32 || publicKey.length !== 32 || nonce.length !== 24 || box.length < 16) throw new Error('length');
      opened = nacl.box.open(box, nonce, publicKey, secret);
      if (!opened) throw new Error('authentication');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(opened);
      const result = wbImportJson(text);
      if (result.ok) {
        try { $notification.post('WorkBuddy 文件导入成功', '', '新增 ' + result.counts.added + '，更新 ' + result.counts.updated + '；共 ' + result.counts.total + ' 个账号。未执行签到或对话。'); } catch (_) { /* browser also shows counts */ }
      }
      reply(result.ok ? 200 : ['busy', 'race'].includes(result.code) ? 409 : 422, result);
    } catch (_) { error(400, 'decrypt', '无法验证或解密本次文件。账号导入未确认成功，请检查本机状态后再试。'); }
    finally { if (secret) secret.fill(0); if (opened) opened.fill(0); }
  } catch (_) {
    if (!completed) error(503, 'local', '本机导入暂不可用，未确认写入。请检查模块、存储和运行模式；不要发送账号日志。');
  }
})();
