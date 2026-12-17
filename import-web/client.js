/* Local browser code. The selected file is never sent as plaintext or stored in browser storage. */
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const button = byId('import'), file = byId('file'), note = byId('note'), pass = byId('backup-password');
  let busy = false, armed = false;
  let lastError = '';
  byId('safe').onchange = () => { button.disabled = !byId('safe').checked || !file.files.length || busy || armed; };
  pass.oninput = () => { if (!busy && !armed && file.files.length && byId('safe').checked) button.disabled = false; };
  file.onchange = () => {
    armed = false; pass.value = '';
    button.disabled = !file.files.length || !byId('safe').checked || busy;
    note.textContent = file.files.length ? '文件已选好。点击导入；WorkDaddy 加密备份会提示输入导出密码。' : '请选择你自己导出的账号 JSON。';
  };
  function b64(bytes) {
    let value = '';
    for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(value);
  }
  function unb64(value) {
    const s = atob(value), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function random(size) {
    if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') throw new Error('random');
    const bytes = new Uint8Array(size);
    window.crypto.getRandomValues(bytes);
    return bytes;
  }
  function utf8(text) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
    const raw = unescape(encodeURIComponent(text)), out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function readText(selected) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('file'));
      reader.readAsText(selected, 'UTF-8');
    });
  }
  async function call(path, options) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
    try {
      const response = await fetch(path, Object.assign({ cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller ? controller.signal : undefined }, options));
      if (response.headers.get('X-WB-Local-Import') !== '1') throw new Error('route');
      const data = await response.json();
      if (!response.ok && !data.code) throw new Error('route');
      return data;
    } finally { if (timer) clearTimeout(timer); }
  }
  function decodeWorkDaddyInWorker(source, password, onPhase) {
    return new Promise((resolve, reject) => {
      const error = message => { const value = new Error('local-decoder'); value.wbImportMessage = message; return value; };
      if (typeof Worker !== 'function') { reject(error('此浏览器不支持安全的本机解密线程；账号池未更改。')); return; }
      let worker;
      try { worker = new Worker('/workdaddy-worker.js'); } catch (_) { reject(error('无法启动本机解密线程；请更新 Surge/Safari 后重试。账号池未更改。')); return; }
      let finished = false;
      const finish = (err, value) => {
        if (finished) return;
        finished = true; clearTimeout(timer); worker.terminate();
        if (err) reject(err); else resolve(value);
      };
      const timer = setTimeout(() => finish(error('本机解密超过3分钟，已停止；账号池未更改。请确认密码和设备状态后重试。')), 180000);
      worker.onmessage = event => {
        const data = event.data || {};
        if (data.phase) { if (onPhase) onPhase(data); return; }
        if (data.ok === true && typeof data.value === 'string') finish(null, data.value);
        else finish(error(typeof data.message === 'string' ? data.message : 'WorkDaddy 加密备份解密失败；账号池未更改。'));
      };
      worker.onerror = event => {
        try { event.preventDefault(); } catch (_) {}
        finish(error('浏览器解密线程异常退出；账号池未更改。请更新 Surge/Safari 后重试。'));
      };
      try { worker.postMessage({ text: source, password }); }
      catch (_) { finish(error('无法把文件交给本机解密线程；账号池未更改。')); }
    });
  }
  button.onclick = async () => {
    if (busy || armed || !file.files.length || !byId('safe').checked) return;
    if (location.origin !== 'http://198.51.100.1') { note.textContent = '地址不匹配，已停止。请只在指定本机地址打开。'; return; }
    busy = true; button.disabled = true;
    let plaintext, key, nonce, cipher, normalized, text = '';
    try {
      const selected = file.files[0];
      if (!selected.size || selected.size > 4194304) { note.textContent = '文件为空或超过4 MiB，请选择正确的账号 JSON。'; return; }
      note.textContent = '正在本机读取并识别 JSON…';
      text = await readText(selected);
      let parsed;
      try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) { note.textContent = '文件不是有效 JSON。账号池未更改。'; return; }
      if (parsed && !Array.isArray(parsed) && parsed.wbsExport === 'WorkDaddy') {
        if (!window.WBWorkDaddy || typeof window.WBWorkDaddy.decodeWorkDaddy !== 'function') throw new Error('decoder');
        note.textContent = '检测到 WorkDaddy 加密备份：正在浏览器本地用导出密码解密…';
        const password = pass.value;
        pass.value = '';
        normalized = await decodeWorkDaddyInWorker(text, password, () => {
          note.textContent = '正在本机解密线程派生密钥… 页面仍可响应；密码不会发送给 Surge。';
        });
        text = '';
        plaintext = utf8(normalized);
        normalized = '';
      } else {
        plaintext = utf8(text);
        text = '';
      }
      if (plaintext.length > 524288) { note.textContent = '解密后的 JSON 超过512 KiB；请减少一次导入数量。'; return; }
      note.textContent = '已在本机校验账号数据；正在建立加密会话…';
      const session = await call('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WB-Action': 'open' }, body: '{}' });
      if (!session.ok) { note.textContent = session.message || '无法建立本机会话。'; return; }
      key = nacl.box.keyPair.fromSecretKey(random(32)); nonce = random(24);
      cipher = nacl.box(plaintext, nonce, unb64(session.publicKey), key.secretKey);
      const payload = { v: 1, id: session.id, cap: session.cap, publicKey: b64(key.publicKey), nonce: b64(nonce), box: b64(cipher) };
      plaintext.fill(0); plaintext = null;
      key.secretKey.fill(0); key = null;
      armed = true;
      note.textContent = '正在写入 Surge 本机账号池，请勿关闭页面或切换配置…';
      const result = await call('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WB-Action': 'import' }, body: JSON.stringify(payload) });
      file.value = ''; byId('safe').checked = false;
      if (result.ok) {
        byId('result').hidden = false;
        const c = result.counts;
        byId('counts').textContent = '新增 ' + c.added + ' · 更新 ' + c.updated + ' · 未变化 ' + c.unchanged + ' · 共 ' + c.total + ' 个账号';
        note.textContent = result.message + (result.warning ? '\n' + result.warning : '\n现在可以关闭此页，稍后由主模块使用。');
      } else note.textContent = (result.message || '导入未完成。') + '\n如需重试，请重新选择文件。';
    } catch (error) {
      const localMessage = window.WBWorkDaddy && typeof window.WBWorkDaddy.errorMessage === 'function' ? window.WBWorkDaddy.errorMessage(error) : '';
      note.textContent = localMessage || (error && error.wbImportMessage) || (armed ? '没有收到可靠的导入结果，不能确认是否已写入。请先查看主模块账号状态，不要反复提交。' : '本机导入入口未就绪或浏览器能力不足。请确认 Surge 主模块已更新并启用、规则模式正在运行，再刷新此页。未提交账号文件。');
    } finally {
      if (plaintext) plaintext.fill(0);
      if (key) key.secretKey.fill(0);
      pass.value = '';
      if (nonce) nonce.fill(0);
      if (cipher) cipher.fill(0);
      busy = false; button.disabled = true;
      if (armed) { file.value = ''; byId('safe').checked = false; }
    }
  };
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
