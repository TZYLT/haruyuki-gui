/**
 * The about window and the diagnostics bundle - the Chinese catalogue.
 *
 * The about window's version and licence lines, its update results, and the
 * labels the diagnostics export draws.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const about = {
  "common.about.title": "关于 Haruyuki",
  "common.about.version": "软件版本",
  "common.about.engine": "引擎",
  "common.about.engineVersion": "引擎版本",
  "common.about.engineSource": "引擎来源",
  "common.about.sourceBundled": "随包提供",
  "common.about.sourceExternal": "由你指定",
  "common.about.sourcePath": "在 PATH 中找到",
  "common.about.lastResult": "上次校验",
  "common.about.lastResultOk": "通过",
  "common.about.lastResultEntryMismatch": "哈希不符",
  "common.about.lastResultTreeMismatch": "哈希不符",
  "common.about.lastResultMissing": "未校验",
  "common.about.lastResultUnknown": "未校验",
  "common.about.license": "许可",
  "common.about.licenseLine": "以 Apache-2.0 发布。",
  "common.about.openLicense": "打开 LICENSE",
  "common.about.openNotice": "打开 NOTICE",
  "common.about.openThirdParty": "打开 THIRD-PARTY",
  "common.about.repo": "仓库",
  "common.about.repoUrl": "地址",
  "common.about.issue": "问题反馈",
  "common.about.environment": "运行环境",
  "common.about.platform": "系统",
  "common.about.arch": "架构",
  "common.about.electron": "Electron",
  "common.about.node": "Node",
  "common.about.checkUpdate": "检查更新",
  "common.about.update.checking": "正在检查…",
  "common.about.update.available": "发现新版本 v{latest}（当前 v{current}）",
  "common.about.update.upToDate": "已是最新版本（v{current}）",
  "common.about.update.openPage": "打开下载页",
  "common.about.update.failedRateLimit": "检查失败：已超出查询额度",
  "common.about.update.rateLimitHint": "未认证请求每小时 60 次，按出口 IP 计；请稍后再试",
  "common.about.update.failedNetwork": "检查失败：无法连接到 GitHub",
  "common.about.update.noRelease": "本软件尚未在任何渠道发布过版本",
  "common.about.openFailed": "无法打开该文件：{detail}",
  "common.about.unavailable": "不可用",
  "common.about.bridgeUnavailable": "应用桥不可用，该窗口无法显示所需信息。",
  "common.diagnostics.title": "导出诊断",
  "common.diagnostics.sessionContent":
    "包含当前会话最近 200 条消息（含工具名、参数与结果；不含 API key 或 token）",
  "common.diagnostics.minidump": "包含崩溃转储（minidump）；其中可能含有内存中的敏感数据",
  "common.diagnostics.export": "导出",
  "common.diagnostics.cancel": "取消",
  "common.diagnostics.close": "关闭",
  "common.diagnostics.noSession": "当前没有活动会话",
  "common.diagnostics.emptySessionNote":
    "当前构建没有会话来源，诊断包中会写入一个空占位文件并注明这一点",
  "common.diagnostics.phaseCollect": "正在收集文件",
  "common.diagnostics.phaseCompress": "正在压缩诊断包",
  "common.diagnostics.phaseWrite": "正在写入压缩包",
  "common.diagnostics.progress": "正在处理：{done}/{total}",
  "common.diagnostics.exported": "已导出到 {path}（{size} 字节）",
  "common.diagnostics.failed": "导出失败",
  "common.diagnostics.saveTitle": "保存诊断包",
  "common.diagnostics.zipFilter": "Zip 压缩包",
  "common.diagnostics.capTitle": "诊断包超过 50 MB",
  "common.diagnostics.capMessage": "诊断包为 {size}，超过 {limit} 上限。",
  "common.diagnostics.capFull": "保存全部内容",
  "common.diagnostics.capReduce": "精简到上限以内",
  "common.diagnostics.successTitle": "诊断包已导出",
  "common.diagnostics.successMessage": "已保存 {size} 到 {path}",
  "common.diagnostics.openFolder": "打开文件夹",
  "common.diagnostics.retry": "重试",
  "common.diagnostics.bridgeUnavailable": "诊断桥不可用，无法导出诊断包",
};
