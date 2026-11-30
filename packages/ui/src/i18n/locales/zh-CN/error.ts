/**
 * Every failure sentence - the Chinese catalogue.
 *
 * Transport errors, shell faults, the engine-selection screens and the
 * workspace guards. One part because a sentence is read where the failure is
 * reported, not where it was raised.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const error = {
  "error.network.unreachable": "无法连接到服务",
  "error.unexpected": "发生了意外错误",
  "error.withCode": "出错了（{code}）",
  "error.shell.resourceDenied": "应用试图读取一个它无权访问的文件",
  "error.shell.resourceMissing": "应用找不到需要的一个文件",
  "error.shell.bridgeDenied": "应用请求了一项它没有的能力",
  "error.shell.settingsCorrupt": "设置文件无法读取，已改用默认值",
  "error.shell.engineUnavailable": "引擎未能启动",
  "error.shell.engineCrashed": "引擎意外停止",
  "error.shell.diagnosticExportFailed": "诊断包导出失败",
  "error.shell.staleEngineFound": "上次运行留下的引擎进程仍在运行",
  "error.shell.staleEngineCleanFailed": "无法结束上次留下的引擎进程",
  "error.shell.unsupportedType": "这种文件无法预览",
  "error.runtimeMissing": "找不到随包引擎",
  "error.runtimeMismatch": "引擎校验失败",
  "error.runtimeSpawn": "引擎没能启动",
  "error.runtimeExternal": "外部引擎不可用",
  "error.runtimeExternalFallback": "外部引擎已不可用，已回退随包引擎",
  "error.runtimeChoose": "选择引擎目录",
  "error.runtimeUseBundled": "改用随包引擎",
  "error.runtimeOpenLog": "打开日志",
  "error.runtimePath": "引擎路径",
  "error.runtimeExpected": "期望 sha256",
  "error.runtimeActual": "实际 sha256",
  "error.runtimeLogPath": "日志目录",
  // 目录已被另一个存活的进程占用时的拒绝。两壳共用同一句，并给出两个答案：
  // 换一个属于用户自己的目录，或者退出。
  "error.runtimeHomeInUse": "这个目录已被另一个 Haruyuki 使用。",
  "error.runtimeHomeChoose": "换个目录",
  "error.runtimeHomeQuit": "退出",
  "error.runtimeMissingTitle": "未找到 Haruyuki 引擎",
  "error.runtimeSearchedPaths": "已查找：{paths}",
  "error.runtimeInvalidTitle": "这个目录不是可用的引擎",
  "error.runtimeInvalidMissing": "缺少：{entries}",
  "error.runtimeUntestedTitle": "该引擎版本未经测试",
  "error.runtimeUntestedVersions": "期望版本 {expected}，实际版本 {actual}",
  "error.runtimeConnectAnyway": "仍要连接",
  "error.workspaceMissingTitle": "当前没有打开文件夹",
  "error.workspaceMissingRisk": "在主目录 {homeDir} 中启动后，引擎会把文件写入该目录。",
  "error.workspaceUseHomeDir": "了解风险并使用主目录",
  // 分开的两行。引擎停了，窗口和内容都还在；内核停了，壳自己的子进程
  // 一起没了，是另一句话，也是另一种修复。
  "error.runtimeEngineLost": "引擎已断开",
  "error.runtimeCoreStopped": "Haruyuki 内核已停止",
};
