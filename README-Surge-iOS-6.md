# WorkBuddy 多账号签到｜Surge iOS 6

本目录只包含 **Surge iOS 6** 配置，不包含 Quantumult X、Loon、Egern、Stash 或其他客户端配置。

## 文件

- `wb_multi.sgmodule`：主模块；两个本地时间 cron、手动轮询、账号管理、本机导入、只读状态面板。
- `wb_multi_capture.sgmodule`：临时 HTTPS 响应捕获模块。只在登录/令牌轮换时启用，捕获完成后停用。
- `wb_multi.js`：主脚本和捕获脚本共用的 JavaScript。

## 功能边界

- 账号记录和令牌只写入 Surge `$persistentStore`；脚本不会读取或修改 WorkBuddy 客户端文件。
- 每个账号串行刷新令牌、查询普通签到状态并尝试普通签到。
- 成长中心活跃只在热力图明确确认“今日为 0”时尝试一条真实极简对话；每个账号每日先持久化尝试标记，异常或超时不会自动重发。
- 连续奖励只读取状态，不自动兑换、抽奖、盲盒、补签或旅行。
- 面板是只读状态显示；点击面板不会执行轮询。执行请使用“立即轮询”脚本。
- 默认每天设备本地时间 05:00 和 13:00 各运行一轮；超过 6 个账号会按游标分批执行。

## GitHub 一键导入

公开仓库：<https://github.com/QingC12/Surge>

- [一键安装主模块（签到 / 账号管理）](surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FQingC12%2FSurge%2Fmain%2Fwb_multi.sgmodule)
- [一键安装临时捕获模块](surge:///install-module?url=https%3A%2F%2Fraw.githubusercontent.com%2FQingC12%2FSurge%2Fmain%2Fwb_multi_capture.sgmodule)

主模块和捕获模块都会从公开仓库的 `main/wb_multi.js` 下载脚本。公开仓库只含脚本、模块、说明和离线测试，不含任何 WorkBuddy 账号、密码、AT 或 RT。模块安装后仍由用户在 Surge 本机捕获或导入凭证。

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

**方式二：Surge 快捷指令本机导入**

如果你已有自己的 AT/RT，可用 iOS“快捷指令”运行 Surge 的 `WorkBuddy 多账号-本机导入` generic 脚本，并把账号 JSON 作为快捷指令参数传入。密钥只在设备本机输入/传递，不放进模块参数或 GitHub。示例格式：

```json
[{"alias":"账号A","accessToken":"Bearer <该账号AT>","refreshToken":"<该账号RT>"}]
```

导入脚本会校验令牌类型、UID 配对和国内签发域。请勿把真实令牌贴到聊天、公开 gist 或仓库 Issue。

### C. 验证后再启用定时

1. 在 Surge 的脚本列表中长按 `WB多账号-账号管理` 运行 `list`，核对账号数量和别名。
2. 长按并运行 `WB多账号-立即轮询`。首次建议仅导入一个账号；检查 Surge 通知和只读面板中的签到状态。
3. 若主模块状态显示签到成功/今日已签到，再保留定时设置。发现令牌或身份错误时先停用 cron，不要反复触发真实对话。
4. 面板只显示状态；点击面板只刷新状态，不会运行完整任务。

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
- 已完成 Node 语法检查和纯 mock 离线回归；没有真实账号、真实接口、Surge iOS 6 真机和 iOS 后台唤醒验证，因此不能承诺首次导入后必然成功。
- 如果遇到“热力图未知”“身份不匹配”“业务码失败”，脚本会停止该账号对应动作，不把未知状态当作成功，也不会盲目重复真实对话。

## 参考

- Surge Script：<https://manual.nssurge.com/scripting/overview.html>
- Surge JavaScript API：<https://manual.nssurge.com/scripting/api.html>
- Surge generic script：<https://manual.nssurge.com/scripting/generic.html>
- Surge cron script：<https://manual.nssurge.com/scripting/cron.html>
- Surge module：<https://manual.nssurge.com/profile/module.html>
