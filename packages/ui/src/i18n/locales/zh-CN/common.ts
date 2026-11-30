/**
 * The shell's own copy that belongs to no single page - the Chinese catalogue.
 *
 * The common actions and states, the full-window crash surface, the status bar
 * and the application menu, plus the accessibility label a shared control uses.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const common = {
  "common.action.cancel": "取消",
  "common.action.confirm": "确认",
  "common.action.delete": "删除",
  "common.action.save": "保存",
  "common.state.loading": "加载中",
  "common.state.empty": "暂无内容",
  "common.state.error": "出错了",
  "common.crash.engineTitle": "引擎意外停止",
  "common.crash.rendererTitle": "界面已停止",
  "common.crash.description": "某个依赖进程意外结束，应用已停止。导出诊断包是反馈问题的最好方式。",
  "common.crash.engineDetails": "引擎已退出，退出码 {code}（信号 {signal}）。详情见诊断包。",
  "common.crash.rendererDetails":
    "界面进程已停止（原因 {reason}，退出码 {exitCode}）。详情见诊断包。",
  "common.crash.export": "导出诊断",
  "common.crash.restart": "重启应用",
  "common.crash.quit": "退出应用",
  "common.crash.bridgeUnavailable": "诊断桥不可用，无法执行该操作",
  "common.crash.notAvailable": "未记录",
  "common.crash.watchdogNotActive": "引擎看门狗未被确认生效（{state}）；详情见诊断包。",
  "common.menu.title": "帮助",
  "common.menu.exportDiagnostics": "导出诊断…",
  "common.menu.openLogs": "打开日志目录",
  "common.menu.restart": "重启应用",
  "common.menu.cleanupStale": "清理遗留引擎…",
  "common.menu.cleanupStaleCount": "清理遗留引擎（{count}）…",
  "common.menu.cleanupTitle": "遗留的引擎进程",
  "common.menu.cleanupMessage":
    "上次运行留下了 {count} 个无法确认身份的引擎进程。请逐个核对后再结束：\n\n{details}",
  "common.menu.cleanupConfirm": "结束进程",
  "common.menu.cleanupCancel": "取消",
  "common.menu.cleanupDone": "已结束 {count} 个遗留引擎进程。",
  "common.menu.cleanupFailed": "部分遗留进程无法结束。",
  "common.menu.openLogsFailed": "无法打开日志目录。",
  "common.menu.about": "关于 Haruyuki",
  // 状态栏项的五个状态。宿主侧的文案和面板走同一张表：在这里硬编码一个英文词，
  // 在中文编辑器里就是一个没翻译的词。
  "common.engine.status.inactive": "未启动",
  "common.engine.status.starting": "正在启动",
  "common.engine.status.connected": "已连接",
  "common.engine.status.disconnected": "已断开",
  "common.engine.status.failed": "失败",
  "common.engine.tooltip.version": "引擎版本：{version}",
  "common.engine.tooltip.source": "引擎来源：{source}",
  "common.engine.tooltip.cwd": "工作目录：{cwd}",
  "common.engine.tooltip.open": "点击打开 Haruyuki 面板。",
  "a11y.action.delete": "删除",
};
