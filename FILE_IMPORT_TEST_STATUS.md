# WorkBuddy Surge iOS 6 — 选择 JSON 文件导入（测试版）

本地 Safari 文件导入代码：
- `wb_json_file_import.js`：Surge `http-request` 处理脚本（生成物）
- `import-web/`：页面、浏览器端和严格 JSON 验证源文件
- `test_wb_json_file_import.js`：Node VM 加密端到端模拟测试

## 重要：暂不把此代码当作手机已验收的正式方案

代码使用 Surge iOS 6 `http-request` 直接返回页面/数据，不用 `127.0.0.1`、`localhost` 或已移除的 Surge 回环功能。试验地址是 `http://198.51.100.1/`（TEST-NET-2 文档地址）。它不是本地服务器，也不是系统防火墙：必须确认所有 HTTP 请求由 Surge 接管，且 `http-request` 脚本成功触发。Surge 停用、配置切换、脚本禁用/语法错误/超时、网络模式不接管等状态下的表现未经真机验证。HTTP 网页亦非 HTTPS；页面信任和网络完整性不能由加密请求体单独解决。不要在真凭证上使用，直到无害探针验收通过。

## 代码生成 / 离线测试

```sh
python3 build_file_import.py
node --check wb_json_file_import.js
node test_wb_json_file_import.js
```

生成的脚本随附 TweetNaCl.js 1.0.3（Unlicense），运行无 CDN。浏览器通过 Surge 内置 `$done({response: ...})` 获取页面。文件从浏览器加密后才进入 HTTP 请求正文；短期会话一次性使用。仅降低抓包正文暴露明文的风险，不抵抗恶意代理、页面/脚本被替换、Surge 内其他脚本或 iOS 高权限组件。

## 本地模块接入与当前验收状态

`wb_multi.sgmodule` 已包含 `http-request` 入口，显式使用 `engine=webview`，匹配 `http://198.51.100.1/`；Surge 官方文档说明该类脚本在规则匹配和上游发送之前执行，可由 `$done({response: ...})` 直接返回响应。模块 `[Rule]` 增加了 `IP-CIDR,198.51.100.1/32,REJECT,no-resolve`，作为模块启用时的拒绝兜底；它不是系统级防火墙，模块停用或流量未经过 Surge 时不提供保证。该设计不依赖已移除的 Surge 6 回环功能，也不需 DNS 映射。

代码生成、模块匹配静态检查、Node VM 加密模拟和原 WorkBuddy 回归通过。用户已用无凭证探针在 Surge iOS 6 / Safari 真机确认请求进入本地 handler、解密并到达令牌校验，返回预期缺少令牌提示，账号池未导入探针。**禁用 handler 后的 IP-CIDR 拒绝回退、真实账号导入和服务端接受状态仍未验收；在拒绝回退验收前不要使用真实账号 JSON。**

## 必须完成的剩余无害真机验收

在模块更新后，只用 `{ "probe": "not-a-credential" }` 做剩余故障回退测试，绝不使用账号/JWT：
1. 确认模块启用且 Surge 处于 Rule 模式，暂时禁用 `wb_json_file_import` 处理脚本，在 Safari 打开 `http://198.51.100.1/`。
2. 确认顶部 `IP-CIDR` 拒绝规则拦截请求；若出现可访问页面、外部内容或结果不确定，立即停止，不要选择账号文件。
3. 重新启用 handler。检查 Recent Requests、脚本日志和 HTTP Capture，确保无上游响应、无明文探针/凭证输出。
4. 本测试只验证 Surge iOS 6 / Rule 模式下的本机行为；不外推到模块关闭、其他网络模式、配置切换或后台唤醒。

此前已完成的无害探针通过证明加密 POST 到达 handler、解密和严格校验路径可用；并不证明禁用 handler 时的拒绝回退，也不等于真实账号导入或服务端接受状态通过。Node VM 测试仍只验证合成数据和隔离运行。
