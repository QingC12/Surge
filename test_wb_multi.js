const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, 'wb_multi.js'), 'utf8');
const moduleSource = fs.readFileSync(path.join(__dirname, 'wb_multi.sgmodule'), 'utf8');
const dataStore = new Map();
const calls = [];
let checkedIn = false;
let checkinResult = { status: 200, body: { code: 0, data: { credit: 100 } } };
let creditResult = { status: 200, body: { code: 0, data: { Response: { Data: { Accounts: [
  { CycleCapacityRemainPrecise: '1234.50', CapacityRemainPrecise: '1500' },
  { CapacityRemain: '0' }
] } } } } };
let creditPages = null;
let growthResult = { status: 200, body: { code: 0, data: { streak: { days: 3 }, redemption_status: { tier_7d_status: 'locked', tier_14d_status: 'locked', tier_28d_status: 'locked' } } } };
let heatmapScoreValue = 0;
let heatmapResponseStatus = 200;
let checkinStatusOverride = null;
const fakeDate = new Date();
function jwt(payload) {
  const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return 'eyJhbGciOiJub25lIn0.' + b + '.signature';
}
const initialAT = jwt({ sub: 'uid-123456', typ: 'Bearer', exp: 2000000000, preferred_username: 'private-phone' });
const initialRT = jwt({ sub: 'uid-123456', typ: 'Offline', exp: 2000000000, preferred_username: 'private-phone' });
const nextAT = jwt({ sub: 'uid-123456', typ: 'Bearer', exp: 2000000000 });
const nextRT = jwt({ sub: 'uid-123456', typ: 'Offline', exp: 2000000000 });
function body(value) { return typeof value === 'string' ? value : JSON.stringify(value); }
function request(method, options, callback) {
  calls.push({ method, url: options.url, body: options.body });
  const url = options.url;
  let response = { status: 200, body: { code: 0, data: {} } };
  if (url.includes('/token/refresh')) response.body = { code: 0, data: { accessToken: nextAT, refreshToken: nextRT } };
  else if (url.endsWith('/get-user-resource')) {
    const req = JSON.parse(options.body || '{}');
    if (creditPages) response = creditPages[req.PageNumber] || { status: 200, body: { code: 0, data: { Response: { Data: { Accounts: [] } } } } };
    else response = creditResult;
  }
  else if (url.endsWith('/checkin-activity-status')) response.body = { code: 0, data: checkinStatusOverride || { today_checked_in: checkedIn, streak_days: 3 } };
  else if (url.endsWith('/daily-checkin')) {
    response = checkinResult;
    if (response.status >= 200 && response.status < 300 && response.body && (response.body.code === 0 || response.body.code === '0')) checkedIn = true;
  }
  else if (url.endsWith('/growth/heatmap')) {
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    response = { status: heatmapResponseStatus, body: { code: 0, data: { today, cells: [{ date: today, score: heatmapScoreValue }] } } };
  } else if (url.endsWith('/webchat/conversations')) response.body = { code: 0, data: { conversationId: 'c-test' } };
  else if (url.endsWith('/chat/completions')) response.body = 'data: {"id":"cmb-test","choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n';
  else if (url.endsWith('/activity/growth/streak')) response = growthResult;
  callback(null, { status: response.status, headers: {} }, body(response.body));
}
const context = {
  console: { log() {} }, Date, Math, JSON, Number, String, Object, Array, RegExp, Error, Promise,
  Buffer,
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  setTimeout: fn => { fn(); return 1; },
  $persistentStore: {
    read: key => dataStore.has(key) ? dataStore.get(key) : null,
    write: (value, key) => { if (value === null) dataStore.delete(key); else dataStore.set(key, value); return true; }
  },
  $httpClient: {
    get: (o, cb) => request('GET', o, cb),
    post: (o, cb) => request('POST', o, cb)
  },
  $notification: { post() {} },
  $script: { type: 'generic' }, $argument: '', $trigger: 'editor', $done() {}
};
vm.createContext(context);
vm.runInContext(source, context);

(async () => {
  assert.match(source, /if \(isPanelTrigger\) \{\s*try \{ await refreshPanelSnapshot\(\);/);
  assert.match(moduleSource, /WB多账号 = .*update-interval=1(?:,|$)/m, 'panel auto-updates on every entry to the iOS policy-selection view');
  assert.strictEqual(context.jwtClaims(initialAT).sub, 'uid-123456');
  const pair = context.findTokens({ data: { accessToken: initialAT, refreshToken: initialRT } });
  assert.strictEqual(pair.accessToken, initialAT);
  assert.strictEqual(pair.refreshToken, initialRT);
  assert.strictEqual(context.authUrlAllowed('https://login.workbuddy.cn/oauth/callback'), true);
  assert.strictEqual(context.authUrlAllowed('https://example.net/token'), false);
  assert.match(context.requestId(), /^[0-9a-f]{32}$/);
  const sse = context.parseSse('data: {"id":"cmb-ok","choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n');
  assert.strictEqual(sse.done, true);
  assert.strictEqual(sse.messageId, 'cmb-ok');
  assert.strictEqual(context.heatmapScore({ data: { today: context.beijingDate(), cells: [{ date: context.beijingDate(), score: '2' }] } }), 2);
  assert.strictEqual(context.parseCreditBalance({ code: 0, data: { accounts: [{ CapacityRemain: 0 }] } }).credits, 0, 'zero is a valid balance');
  assert.throws(() => context.parseCreditBalance({ code: 0, data: { accounts: [] } }), /empty|余额/);
  assert.strictEqual(context.displayCredits(12345.6), '12,345.6');

  // A full first page must not be mistaken for the entire balance.
  const fullPage = Array.from({ length: 100 }, () => ({ CapacityRemain: 1 }));
  creditPages = {
    1: { status: 200, body: { code: 0, data: { Response: { Data: { Accounts: fullPage } } } } },
    2: { status: 200, body: { code: 0, data: { Response: { Data: { Accounts: [{ CapacityRemain: 2 }] } } } } }
  };
  const paged = await context.getCreditBalance({ uid: 'uid-123456', accessToken: initialAT });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(paged)), { credits: 102, count: 101 });
  assert.deepStrictEqual(calls.filter(x => x.url.endsWith('/get-user-resource')).slice(-2).map(x => JSON.parse(x.body).PageNumber), [1, 2]);
  creditPages = null;

  // Missing growth fields stay unknown, never become zero / “暂无可领”.
  growthResult = { status: 200, body: { code: 0, data: {} } };
  const oldGrowth = { uid: 'uid-123456', accessToken: initialAT, refreshToken: initialRT, growthDays: 9, growthFetchedAt: 123, growthRewardsKnown: true, availableRewards: [], growthRewardsFetchedAt: 123 };
  const growthText = await context.readStreakRewards(oldGrowth);
  assert.match(growthText, /数据未知/);
  assert.strictEqual(oldGrowth.growthDays, 9);
  assert.strictEqual(oldGrowth.growthFetchedAt, 123);
  assert.strictEqual(oldGrowth.growthQueryFailed, true);
  assert.strictEqual(oldGrowth.growthRewardsQueryFailed, true);
  dataStore.set('wbm.accounts.v1', JSON.stringify([oldGrowth]));
  assert.match(context.panelResult().content, /成长 9天\*/);
  assert.match(context.panelResult().content, /奖励 未知\*/);
  // Valid streak with absent reward fields must retain a stale marker, not claim “none available”.
  growthResult = { status: 200, body: { code: 0, data: { streak: { days: 4 } } } };
  const oldReward = { ...oldGrowth, growthQueryFailed: false, growthRewardsQueryFailed: false, growthRewardsKnown: true, growthRewardsFetchedAt: 123 };
  await context.readStreakRewards(oldReward);
  assert.strictEqual(oldReward.growthDays, 4);
  assert.strictEqual(oldReward.growthRewardsFetchedAt, 123);
  assert.strictEqual(oldReward.growthRewardsQueryFailed, true);
  dataStore.set('wbm.accounts.v1', JSON.stringify([oldReward]));
  assert.match(context.panelResult().content, /奖励 未知\*/);

  // Missing normal-streak data does not refresh its prior value/timestamp.
  checkinStatusOverride = { today_checked_in: true };
  const oldCheckin = { ...oldGrowth, checkinDays: 9, checkinFetchedAt: 123, checkinStreakQueryFailed: false };
  dataStore.set('wbm.accounts.v1', JSON.stringify([oldCheckin]));
  await context.refreshPanelData();
  const afterReadOnly = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(afterReadOnly.checkinDays, 9);
  assert.strictEqual(afterReadOnly.checkinFetchedAt, 123);
  assert.strictEqual(afterReadOnly.checkinStreakQueryFailed, true);
  assert.match(context.panelResult().content, /普通 9天\*/);
  checkinStatusOverride = null;
  growthResult = { status: 200, body: { code: 0, data: { streak: { days: 3 }, redemption_status: { tier_7d_status: 'locked', tier_14d_status: 'locked', tier_28d_status: 'locked' } } } };
  calls.length = 0;

  dataStore.set('wbm.accounts.v1', JSON.stringify([{ uid: 'uid-123456', alias: 'alpha', accessToken: initialAT, refreshToken: initialRT }]));
  const summary1 = await context.runAll();
  let saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.refreshToken, nextRT, 'rotated RT is persisted');
  assert.strictEqual(saved.activityAttemptDate, context.beijingDate(), 'daily activity attempt is saved');
  assert.strictEqual(saved.credits, 1234.5, 'official remaining credit balance cached');
  assert.strictEqual(saved.creditFetchFailed, false, 'successful credit snapshot is fresh');
  assert.strictEqual(saved.checkinDate, context.beijingDate(), 'check-in state cached with Beijing date');
  assert.strictEqual(saved.lastCheckinCredit, 100, 'check-in reward is distinct from total balance');
  assert.strictEqual(calls.filter(x => x.url.endsWith('/get-user-resource')).length, 1, 'one read-only credit query per run');
  const callsBeforePanel = calls.length;
  const panel = context.panelResult();
  assert.strictEqual(calls.length, callsBeforePanel, 'rendering panel content itself does not send requests');
  assert.match(panel.title, /账户看板/);
  assert.match(panel.content, /💰 积分 1,234\.5｜缓存 1\/1/);
  assert.match(panel.content, /01 🟢 alpha/);
  assert.match(panel.content, /积分 1,234\.5｜今日已签/);
  assert.match(panel.content, /普通 3天｜成长 3天·已尝试/);
  assert.match(panel.content, /奖励 —｜最近 \+100｜更新 \d{2}:\d{2}/);
  assert.doesNotMatch(panel.content, /积分余额|今日签到|普通连签|成长连签|最近签到|数据缓存|打开此面板/, 'compact labels avoid repeated long rows');
  assert(panel.content.split('\n').every(line => line.length <= 38), 'panel lines stay short enough for Surge');
  assert.doesNotMatch(panel.content, /签到成功 \+100/, 'reward is shown separately, never confused with balance or check-in status');
  const oneAccountSnapshot = dataStore.get('wbm.accounts.v1');
  dataStore.set('wbm.accounts.v1', JSON.stringify([
    { uid: 'uid-one', alias: '01-one', refreshToken: 'x', lastRunAt: 1 },
    { uid: 'uid-two', alias: '02-two', refreshToken: 'x', lastRunAt: 1 },
    { uid: 'uid-three', alias: '03-three', refreshToken: 'x', lastRunAt: 1 }
  ]));
  const multiPanel = context.panelResult().content;
  assert.match(multiPanel, /01-one[\s\S]*\n\n02 🟢 02-two[\s\S]*\n\n03 🟢 03-three/, 'account blocks are separated by one blank line');
  dataStore.set('wbm.accounts.v1', oneAccountSnapshot);
  const callsBeforeLivePanel = calls.length;
  const livePanelSummary = await context.refreshPanelSnapshot();
  const livePanelCalls = calls.slice(callsBeforeLivePanel);
  assert.match(livePanelSummary, /状态已更新/);
  assert.strictEqual(livePanelCalls.filter(x => x.url.endsWith('/get-user-resource')).length, 1, 'panel refresh reads current credit balance');
  assert.strictEqual(livePanelCalls.some(x => x.url.endsWith('/checkin-activity-status')), true, 'panel refresh reads current check-in status');
  assert.strictEqual(livePanelCalls.some(x => x.url.endsWith('/activity/growth/heatmap')), true, 'panel refresh reads current heatmap');
  assert.strictEqual(livePanelCalls.some(x => x.url.endsWith('/activity/growth/streak')), true, 'panel refresh reads current growth streak');
  assert.strictEqual(livePanelCalls.some(x => x.url.endsWith('/daily-checkin')), false, 'panel refresh never claims check-in');
  assert.strictEqual(livePanelCalls.some(x => x.url.endsWith('/chat/completions') || x.url.endsWith('/webchat/conversations')), false, 'panel refresh never sends growth chat');
  saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.activityHeatmapDate, context.beijingDate(), 'panel refresh stores the current heatmap date');
  assert.strictEqual(saved.activityHeatmapScore, 0, 'panel refresh stores live zero score');
  assert.match(context.panelResult().content, /成长 3天·已尝试/);
  heatmapScoreValue = 1;
  const callsBeforeActivePanel = calls.length;
  await context.refreshPanelSnapshot();
  const activePanelCalls = calls.slice(callsBeforeActivePanel);
  saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.activityDate, context.beijingDate(), 'positive heatmap marks today active');
  assert.match(context.panelResult().content, /成长 3天·已活跃/);
  assert.strictEqual(activePanelCalls.some(x => x.url.endsWith('/chat/completions') || x.url.endsWith('/daily-checkin')), false, 'positive panel refresh stays read-only');
  assert.strictEqual(dataStore.has('wbm.runlock.v1'), false, 'panel snapshot refresh clears lock');
  assert.strictEqual(JSON.parse(dataStore.get('wbm.accounts.v1'))[0].credits, 1234.5);
  assert.strictEqual((summary1.match(/签到成功/g) || []).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/chat/completions')).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/conversations/c-test/stop')).length, 1);
  assert.strictEqual(calls.filter(x => x.url.endsWith('/conversations/c-test/delete')).length, 0);
  assert.strictEqual(calls.some(x => /redeem|lottery|blindbox|makeup/.test(x.url)), false, 'no redemption or lottery endpoints');
  assert.strictEqual(dataStore.has('wbm.runlock.v1'), false, 'lock cleared');

  await context.runAll();
  assert.strictEqual(calls.filter(x => x.url.endsWith('/chat/completions')).length, 1, 'second daily run does not send another chat');
  assert.strictEqual(calls.filter(x => x.url.endsWith('/daily-checkin')).length, 1, 'already checked-in account is idempotent');
  assert.strictEqual(calls.filter(x => x.url.endsWith('/get-user-resource')).length, 4, 'run and panel refresh read current balances');
  creditResult = { status: 503, body: { code: 9 } };
  await context.runAll();
  saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.state, 'ready', 'credit query failure does not fail check-in run');
  assert.strictEqual(saved.credits, 1234.5, 'failed refresh preserves previous balance');
  assert.strictEqual(saved.creditFetchFailed, true, 'panel can mark stale balance');
  assert.match(context.panelResult().content, /旧缓存/);
  const callsBeforeReadOnly = calls.length;
  const readSummary = await context.refreshPanelData();
  const readCalls = calls.slice(callsBeforeReadOnly);
  assert.match(readSummary, /状态已更新/);
  assert.strictEqual(readCalls.some(x => x.url.endsWith('/daily-checkin')), false, 'read-only refresh never checks in');
  assert.strictEqual(readCalls.some(x => x.url.endsWith('/chat/completions') || x.url.endsWith('/webchat/conversations')), false, 'read-only refresh never creates chat');
  assert.strictEqual(readCalls.filter(x => x.url.endsWith('/get-user-resource')).length, 1);
  saved = JSON.parse(dataStore.get('wbm.accounts.v1'))[0];
  assert.strictEqual(saved.credits, 1234.5, 'failed read-only balance refresh keeps prior snapshot');
  assert.strictEqual(saved.creditFetchFailed, true);
  assert.ok(saved.statusReadAt > 0);

  checkedIn = false;
  checkinResult = { status: 200, body: { code: 10001, msg: '请稍后重试' } };
  let transientFailure = false;
  try { await context.doCheckin({ uid: 'uid-123456', accessToken: nextAT }, { active: true }); }
  catch (e) { transientFailure = /签到失败/.test(e.message); }
  assert.strictEqual(transientFailure, true, 'transient code 10001 is not misreported as already checked in');
  console.log('PASS: JWT classification, allowlist, SSE parsing, heatmap, token rotation, idempotency, cleanup, read-only rewards, transient check-in error.');
})().catch(e => { console.error(e.stack || e); process.exit(1); });
