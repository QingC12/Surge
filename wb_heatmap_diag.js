'use strict';

const STORE_KEY = 'wbm.accounts.v1';
const BASE = 'https://www.workbuddy.cn';
const MAX_ACCOUNTS = 6;
const USER_AGENT = 'WorkBuddy/5.12.3 WorkBuddy/5.12.3 CLI/2.181.0';

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}
function fieldShape(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return typeOf(value);
  const keys = Object.keys(value);
  const fields = keys.filter(key => allowed.includes(key)).sort()
    .map(key => key + ':' + typeOf(value[key]));
  const other = keys.filter(key => !allowed.includes(key)).length;
  if (other) fields.push('other_fields=' + other);
  return 'object{' + fields.join(',') + '}';
}
function todayBeijing() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function scoreSummary(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : 'type=' + typeOf(value);
}
function activitySummary(value) {
  if (typeof value === 'boolean') return String(value);
  if ((typeof value === 'number' && (value === 0 || value === 1)) ||
      (typeof value === 'string' && /^(0|1|true|false)$/i.test(value))) return String(value);
  return 'type=' + typeOf(value);
}
function summarize(payload) {
  const lines = ['top=' + fieldShape(payload, ['code', 'data', 'msg', 'message'])];
  const data = payload && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? payload.data : null;
  if (payload && Object.prototype.hasOwnProperty.call(payload, 'code')) {
    lines.push('code=' + (payload.code === 0 || payload.code === '0' ? '0' : 'type=' + typeOf(payload.code)));
  }
  if (!data) {
    lines.push('data=' + (payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? typeOf(payload.data) : 'missing'));
    return lines.join(' ; ');
  }
  lines.push('data=' + fieldShape(data, ['today', 'cells', 'range', 'updated_at']));
  const today = data.today;
  if (today && typeof today === 'object' && !Array.isArray(today)) {
    lines.push('today=' + fieldShape(today, ['date', 'is_active', 'score', 'active', 'status_text']));
    lines.push('today.is_active=' + activitySummary(today.is_active));
    if (Object.prototype.hasOwnProperty.call(today, 'score')) lines.push('today.score=' + scoreSummary(today.score));
  } else {
    lines.push('today=' + typeOf(today));
  }
  if (Array.isArray(data.cells)) {
    const sample = data.cells.find(cell => cell && typeof cell === 'object' && !Array.isArray(cell));
    const todayCells = data.cells.filter(cell => cell && String(cell.date || '').slice(0, 10) === todayBeijing());
    const todayScores = todayCells.map(cell => scoreSummary(cell.score));
    lines.push('cells=array(' + data.cells.length + ') item=' + (sample ? fieldShape(sample, ['date', 'score']) : 'none'));
    lines.push('today_cell_count=' + todayCells.length + (todayScores.length ? ' today_cell_score=' + todayScores.join(',') : ''));
  } else {
    lines.push('cells=' + typeOf(data.cells));
  }
  return lines.join(' ; ');
}
function requestHeatmap(account) {
  return new Promise(resolve => {
    const options = {
      url: BASE + '/activity/growth/heatmap',
      method: 'GET',
      headers: {
        'Authorization': 'Bearer ' + account.accessToken,
        'X-User-Id': account.uid,
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/plain, */*',
        'Origin': BASE,
        'Referer': BASE + '/profile/growth-center',
        'User-Agent': USER_AGENT
      },
      timeout: 25,
      'auto-redirect': false,
      'auto-cookie': false,
      insecure: false
    };
    try {
      $httpClient.get(options, (error, response, body) => {
        const status = response ? Number(response.status || 0) : 0;
        if (error || !response) {
          resolve({ status: status, networkError: true, summary: '' });
          return;
        }
        let payload;
        try { payload = typeof body === 'string' ? JSON.parse(body || '{}') : body; }
        catch (_) { resolve({ status: status, networkError: false, summary: 'body=invalid-json' }); return; }
        resolve({ status: status, networkError: false, summary: summarize(payload) });
      });
    } catch (_) {
      resolve({ status: 0, networkError: true, summary: '' });
    }
  });
}
function notifyResult(text) {
  try { console.log('[WBHeatmapDiag]\n' + text); } catch (_) {}
  try { $notification.post('WorkBuddy 热力图只读诊断', '未记录令牌、账号标识或原始响应', text.slice(0, 3500)); } catch (_) {}
}

(async function main() {
  const output = [];
  try {
    const raw = $persistentStore.read(STORE_KEY);
    if (!raw) {
      notifyResult('账号池为空；诊断未请求网络。');
      $done();
      return;
    }
    let accounts;
    try { accounts = JSON.parse(raw); } catch (_) { throw new Error('本机账号池格式无法解析；未请求网络。'); }
    if (!Array.isArray(accounts)) throw new Error('本机账号池结构不符；未请求网络。');
    if (!accounts.length) {
      notifyResult('账号池为空；诊断未请求网络。');
      $done();
      return;
    }
    const limit = Math.min(accounts.length, MAX_ACCOUNTS);
    output.push('只读 GET /activity/growth/heatmap；不签到、不聊天、不刷新令牌、不写账号池。');
    output.push('仅显示字段/类型及当天活跃数值；账号按本机存储顺序编号，不显示别名或 UID。');
    for (let i = 0; i < limit; i++) {
      const account = accounts[i];
      if (!account || typeof account.accessToken !== 'string' || !account.accessToken || typeof account.uid !== 'string' || !account.uid) {
        output.push(String(i + 1).padStart(2, '0') + ' 缺少有效 access token；未请求该账号。');
        continue;
      }
      const result = await requestHeatmap(account);
      output.push(String(i + 1).padStart(2, '0') + ' HTTP ' + result.status + (result.networkError ? ' network_error' : ' ' + result.summary));
    }
    if (limit < accounts.length) output.push('仅检查前 ' + limit + ' 个账号；其余账号未请求。');
    notifyResult(output.join('\n'));
    $done();
  } catch (error) {
    notifyResult('诊断无法完成：' + (error && error.message === '本机账号池结构不符；未请求网络。' ? error.message
      : error && error.message === '本机账号池格式无法解析；未请求网络。' ? error.message : '发生本地错误；未输出原始异常。'));
    $done();
  }
})();
