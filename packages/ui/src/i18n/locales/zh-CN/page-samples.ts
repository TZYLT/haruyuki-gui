/**
 * The example pages - the Chinese catalogue.
 *
 * The pattern gallery, the command sample and the terminal page.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const pageSamples = {
  "page.terminal.title": "终端",
  "page.terminal.unavailable": "shell 桥未连接，终端不可用。",
  "page.error.retry": "重试",
  "page.commandSample.title": "命令样例",
  "page.commandSample.deviceInfo": "获取设备信息",
  "page.commandSample.terminalKill": "结束样例终端",
  "page.commandSample.answered": "已应答",
  "page.commandSample.accepted": "已发送至引擎",
  "page.commandSample.notAvailable": "该功能暂不可用",
  "page.commandSample.notConnected": "引擎未连接",
  "page.commandSample.scopeRequired": "请先选择一个会话",
  "page.commandSample.badPayload": "请求内容无效",
  "page.patterns.title": "模式画廊",
  "page.patterns.components": "组件",
  "page.patterns.states": "页面状态",
  "page.patterns.state.empty": "空",
  "page.patterns.state.loading": "加载中",
  "page.patterns.state.success": "成功",
  "page.patterns.state.error": "错误",
  "page.patterns.notApplicable": "不适用",
  "page.patterns.sample": "示例",
  "page.patterns.slots": "页面槽位",
  "page.patterns.slotsIntro":
    "同一个页面表面画两次，每个滚动策略一次。四个槽位及其顺序始终不变，区别只在于由哪一层滚动。",
  "page.patterns.slot.title": "标题",
  "page.patterns.slot.toolbar": "工具栏",
  "page.patterns.slot.body": "正文",
  "page.patterns.slot.footer": "页脚",
  "page.patterns.slotHint.title": "页面名称。宿主标签页已经显示名称时省略。",
  "page.patterns.slotHint.toolbar": "标题下方的一行，正文移动时保持可见。",
  "page.patterns.slotHint.body": "页面本身：它要么自己滚动，要么由页面为它滚动。",
  "page.patterns.slotHint.footer": "固定在底部：输入框、审批条或摘要。",
  "page.patterns.policy.surface": "表面滚动",
  "page.patterns.policy.page": "页面滚动",
  "page.patterns.axis.theme": "主题",
  "page.patterns.axis.contrast": "对比度",
  "page.patterns.axis.fontScale": "文字大小",
  "page.patterns.option.light": "浅色",
  "page.patterns.option.dark": "深色",
  "page.patterns.option.normal": "标准",
  "page.patterns.option.high": "高对比",
  "page.patterns.option.small": "小",
  "page.patterns.option.medium": "中",
  "page.patterns.option.large": "大",
};
