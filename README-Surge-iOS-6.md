# WorkBuddy 多账号签到｜Surge iOS 6

本目录只包含 **Surge iOS 6** 配置，不包含 Quantumult X、Loon、Egern、Stash 或其他客户端配置。

## 文件

- `wb_multi.sgmodule`：主模块；两个本地时间 cron、可手动运行的轮询/账号管理/本机导入、只读状态面板。
- `wb_multi_capture.sgmodule`：临时 HTTPS 响应捕获模块。只在登录/令牌轮换时启用，捕获完成后停用。
- `wb_multi.js`：主脚本和捕获脚本共用的 JavaScript。
- `wb_local_paste_import.js`：仅含空占位数组的本机粘贴导入模板；填写凭证后不得上传或分享。
- `LOCAL_PASTE_IMPORT_GUIDE.md`：本机编辑器导入步骤与安全说明。

## 功能边界

- 账号记录和令牌只写入 Surge `$persistentStore`；脚本不会读取或修改 WorkBuddy 客户端文件。
- 每个账号串行刷新令牌、查询普通签到状态并尝试普通签到；轮询时另调用 WorkBuddy 官方网页使用的个人资源接口读取当前剩余积分，按 100 条分页并在不足一整页时确认读完。企业/不限量账号接口尚未接入，不应把它们当作已支持的准确余额。
- 积分查询失败不会导致签到失败，也不会把未知余额伪报为 0；只显示个人接口可识别且完整分页读取到的缓存。若接口始终返回满页或分页异常，合计会标记查询失败而不会采用部分和。
- 成长中心活跃只在热力图明确确认“今日为 0”时尝试一条真实极简对话；每个账号每日先持久化尝试标记，异常或超时不会自动重发。
- 连续奖励只读取状态，不自动兑换、抽奖、盲盒、补签或旅行。
- 面板脚本在每次进入 Surge iOS 策略选择视图、点击刷新或自动间隔到期时，只读同步积分、普通签到状态、成长连签/奖励和当天热力图；不会执行签到或发送对话。查询失败时保留上次成功值并显示 `*` / `热力图未知*`。超过 6 个账号时按游标分批刷新。
- 默认每天设备本地时间 05:00 和 13:00 各运行一轮；超过 6 个账号会按游标分批执行。

## GitHub 一键导入

公开仓库：<https://github.com/QingC12/Surge>

- [一键安装主模块（签到 / 账号管理）](surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FQingC12%2FSurge%2Fmain%2Fwb_multi.sgmodule)
- [一键安装临时捕获模块](surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FQingC12%2FSurge%2Fmain%2Fwb_multi_capture.sgmodule)

主模块和捕获模块都会从同一个固定 Git 提交下载 JS，避免模块与脚本版本漂移。公开仓库只含脚本、模块、说明和离线测试，不含任何 WorkBuddy 账号、密码、AT 或 RT。模块安装后仍由用户在 Surge 本机捕获或导入凭证。

若点击没有唤起 Surge：先安装/打开 Surge iOS 6，再回到此链接点击；也可在 Surge 的模块页面手动添加对应 Raw URL。使用 URL Scheme 前请先确认 URL 的域名为 `raw.githubusercontent.com`、仓库为 `QingC12/Surge`。

## 安装与首次使用

### A. 安装主模块

1. 点击上方“安装主模块”链接，确认由 Surge 打开并预览 `WorkBuddy Multi Check-in`。
2. 在模块安装界面添加主模块。打开模块参数编辑，确认两个设备本地定时：早间 `0 5 * * *`、午间 `0 13 * * *`。按需修改后保存。
3. 主模块不需要 MITM，也不带 WorkBuddy 凭证。先不要等待定时任务，继续配置账号。

### B. 选择一种本机添加账号方式

**方式一：Safari 临时捕获（推荐）**

1. 点击“安装临时捕获模块”，在 Surge 中添加它。
2. 在 Surge 的 MITM 设置里按提示生成/安装 CA，并在 iOS 设置中信任 CA；Surge 主界面开启 MITM。只对捕获说明列出的域名生效。
3. 临时启用捕获模块，在 Safari 打开 WorkBuddy 国内网页并登录一个账号，等待“账号已保存”通知。
4. 回到 Surge，打开主模块状态面板确认账号 UID 后缀出现。**立即停用临时捕获模块**；如果没有其他用途，也关闭 MITM 或移除相关捕获域名。
5. 如有多个账号，重复“临时启用 → Safari 登录另一个账号 → 确认保存 → 停用”。每次只登录一个账号，避免误把令牌归到另一个账号。

**方式二：Safari 选择 JSON 文件（已通过无凭证探针的部分真机验收；真实账号导入及拒绝回退仍未验收）**

该入口不使用快捷指令，也不依赖 Surge 6 已移除的回环功能。更新后的主模块用 `http-request` 脚本直接处理 `http://198.51.100.1/`；此前在 Surge iOS 6 上，无凭证探针已到达本机 handler、通过解密并进入严格字段校验，返回预期的缺少令牌提示，未导入账号。模块顶部 `IP-CIDR` 拒绝规则在禁用 handler 时的故障回退仍未实机验证；因此在该回退验收前不要导入真实账号 JSON。

**在确认模块导入入口指向本机页面前，不要选真实账号 JSON。**无凭证探针已验证页面和加密 POST 到达 handler 并在令牌校验处安全拒绝；但禁用 handler 后的规则拒绝回退尚未实测。首次更新后仍需复核：

1. 更新/启用主模块，并确认 Surge 处于“规则”模式；不要启用 HTTP 抓包保存。
2. 在 Safari 打开 `http://198.51.100.1/`。应显示 WorkBuddy 文件导入页；如果显示无法连接、非本机页面、系统拦截提示或任何外部内容，立即停止，不要选择账号文件。
3. 选择只含 `{"probe":"not-a-credential"}` 的无害 JSON 文件，勾选安全确认后点“导入到 Surge”。预期只显示缺少 refresh token / 格式错误；主模块账号池不得改变。
4. 查看 Surge 的 Recent Requests、脚本日志和 HTTP Capture 状态，确认没有上游响应、没有明文探针/凭证输出。禁用导入脚本但保留模块时再次打开该地址，必须被模块顶部拒绝规则拦截；若请求能外连或结果不确定，停止使用该方案。
5. 只有以上无害验收都通过，才可考虑选择自己的 JSON。选择后文件先在页面加密，再由本机脚本解密、校验并合并到 `wbm.accounts.v1`；结果只报告数量，不会签到或发送对话。不要在页面打开期间停用 Surge、切配置或切网络。

安全边界：该页面使用普通 HTTP 而不是 HTTPS；离线加密只能降低请求抓包中正文暴露凭证的风险，不能抵御被篡改的页面/脚本、恶意代理、配置被停用、其他高权限脚本或 Surge 未接管请求。不可将真实凭证贴入聊天、仓库 Issue 或诊断日志。令牌只做结构/身份字段检查，不验签、不证明服务端接受。

### C. 本机粘贴导入（不经网络）

也可将账号 JSON 在 Surge 本地脚本编辑器中一次性导入；只把凭证粘贴到本机 `wb_local_paste_import.js` 模板，按 [`LOCAL_PASTE_IMPORT_GUIDE.md`](LOCAL_PASTE_IMPORT_GUIDE.md) 操作。该脚本不请求网络、不签到、不发对话。成功后删除已填凭证的本地脚本；不要上传、分享或同步填写后的文件。公开仓库仅保留空占位模板。

### D. 验证后再启用定时

1. 在 Surge 的脚本列表中长按 `wb_multi_control`（标签为 `WB多账号-账号管理`）运行 `list`，核对账号数量和别名。
2. 长按 `wb_multi_manual`（标签为 `WB多账号-立即轮询`）运行一次。首次建议仅导入一个账号；检查 Surge 通知和面板中的签到、成长状态。
3. 若主模块状态显示签到成功/今日已签到，再保留定时设置。发现令牌或身份错误时先停用 cron，不要反复触发真实对话。
4. 面板打开或刷新时会只读查询当前积分，不会执行普通签到或成长对话；普通签到和成长任务仍需运行 `WB多账号-立即轮询`。
5. 成长状态显示 `0天·待活跃` 时，运行一次 `WB多账号-立即轮询`。如果当天热力图明确为 0，脚本会发送一条真实的极简对话来完成活跃尝试；显示 `0天·已尝试` 代表请求已发出但服务端尚未把它计入连续天数，稍后刷新面板或下次状态轮询再看。每个账号每天最多尝试一次，不会反复发送。

## 账号管理与安全

- `list`：查看账号数量、别名和 UID 后缀。
- `rename:<完整 UID 或唯一后缀>:新别名`：本机改名。
- `remove:<完整 UID 或唯一后缀>`：从 Surge 本机存储删除账号记录；不会注销 WorkBuddy 服务端账号。
- 账号数据写在 Surge `$persistentStore`，不是 GitHub 仓库，也不是 Keychain 级别保险箱。保护好设备、Surge 配置和备份。
- Safari 捕获模块只在登录或刷新令牌时临时启用；捕获后停用。不要长期让 MITM 捕获认证流量。
- 两个 cron 按 Surge 所在设备本地时间运行，不是固定北京时间；iOS `wake-system` 不保证准确准点执行。
- 每个账号每天最多尝试一次真实极简对话（仅当热力图明确显示当日为零）；遇到超时也不会自动重试，以避免重复调用。
- 成长连签奖励只读状态，不自动兑换、抽奖、盲盒、补签或旅行。


## 安全与验证说明

- `wb_multi_capture.sgmodule` 只匹配 WorkBuddy/CodeBuddy 国内 HTTPS 域和 Copilot 刷新域；不要长期启用。
- 这是面向公开网页接口的 Surge 重写实现，接口不是稳定公开 API；服务端改字段、撤销令牌或增加风控时可能失败。
- 已完成 Node 语法检查和纯 mock 离线回归；无凭证探针曾在用户的 Surge iOS 6 / iPhone 真机上到达本地 handler 并被令牌校验安全拒绝。真实账号导入、禁用 handler 后的 IP-CIDR 回退、真实账号真实接口及 iOS 后台唤醒仍未验证，因此不能承诺真实凭证可用或整体部署安全。
- 如果遇到“热力图未知”“身份不匹配”“业务码失败”，脚本会停止该账号对应动作，不把未知状态当作成功，也不会盲目重复真实对话。

## 参考

- Surge Script：<https://manual.nssurge.com/scripting/overview.html>
- Surge JavaScript API：<https://manual.nssurge.com/scripting/api.html>
- Surge generic script：<https://manual.nssurge.com/scripting/generic.html>
- Surge cron script：<https://manual.nssurge.com/scripting/cron.html>
- Surge module：<https://manual.nssurge.com/profile/module.html>
