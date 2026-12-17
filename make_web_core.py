from pathlib import Path
p=Path(__file__).resolve().parent
s=(p/'wb_local_paste_import.js').read_text()
start=s.index("  const VAULT =")
end=s.index("  let owner =",start)
helpers=s[start:end]
a=helpers.index('  function report('); b=helpers.index('  function read(',a)
helpers=helpers[:a]+helpers[b:]
helpers=helpers.replace("    mode: '请在 Surge 的本地脚本编辑器中运行此脚本，不要设置定时或网络重写。',", "    input: '文件不是有效 JSON，或超过512 KiB；原账号池未更改。',")
helpers=helpers.replace("还没有填写账号 JSON：请把文件内的全部 JSON 替换到顶部的 [] 位置。", "JSON 中没有账号记录。")
helpers=helpers.replace("if (c.iat != null && (!Number.isFinite(Number(c.iat)) || Number(c.iat) < 0))", "if (c.iat != null && (!Number.isFinite(Number(c.iat)) || Number(c.iat) < 0 || Number(c.iat) > Date.now() / 1000 + 300))")
body=s[end:s.index("  } catch (e) {\n    report(false",end)]
body=body.replace("let owner = '', saved = false, summary = '', releaseFailed = false;", "let owner = '', saved = false, summary = '', releaseFailed = false, counts = null, outcome = null;")
a=body.index('    const trigger ='); b=body.index('    if (readLock())',a)
body=body[:a]+body[b:]
body=body.replace("    let input;\n    try { input = JSON.parse(JSON.stringify(WB_ACCOUNTS)); } catch (_) { fail('shape'); }", "    if (typeof text !== 'string' || text.length > 524288) fail('input');\n    let input;\n    try { input = JSON.parse(text.replace(/^\\uFEFF/, '')); } catch (_) { fail('input'); }")
body=body.replace("        if (oldClaims.sub !== item.uid) fail('corrupt');", "        if (oldClaims.sub !== item.uid || !Number.isFinite(Number(oldClaims.iat || 0)) || Number(oldClaims.iat || 0) < 0 || Number(oldClaims.iat || 0) > Date.now() / 1000 + 300) fail('corrupt');")
body=body.replace("    const serialized = JSON.stringify(rows);", "    counts = { added, updated, unchanged, total: rows.length };\n    const serialized = JSON.stringify(rows);")
body=body.replace("'wb-local-paste-'", "'wb-file-import-'")
ending='''  } catch (e) {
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
'''
out="/* WorkBuddy file import core: strict JSON data only, no network, same main-module vault and lock. */\n'use strict';\nfunction wbImportJson(text) {\n"+helpers+body+ending
(p/'import-web/core.js').write_text(out)
print('Generated strict JSON import core:',len(out.encode()),'bytes')
