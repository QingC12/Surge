/* Same-origin worker isolates password scrypt from Safari's UI thread. */
importScripts('/workdaddy.js');
self.onmessage = async function (event) {
  let source = '', password = '', result = '';
  try {
    source = String(event.data && event.data.text || '');
    password = String(event.data && event.data.password || '');
    if (!self.WBWorkDaddy || typeof self.WBWorkDaddy.decodeWorkDaddy !== 'function') throw new Error('decoder');
    self.postMessage({ phase: 'derive' });
    result = await self.WBWorkDaddy.decodeWorkDaddy(source, password);
    self.postMessage({ ok: true, value: result });
    result = '';
  } catch (error) {
    const message = self.WBWorkDaddy && self.WBWorkDaddy.errorMessage(error);
    self.postMessage({ ok: false, message: message || 'WorkDaddy 加密备份解密失败；账号池未更改。' });
  } finally {
    source = ''; password = ''; result = '';
  }
};
