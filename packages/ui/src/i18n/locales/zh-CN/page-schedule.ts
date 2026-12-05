/**
 * 排程页正文。
 *
 * 共用排程页绘制的文案，位于 `page.schedule.` 前缀下。文案区分页面绝不能合并的
 * 事实：「下次运行未知」不等于「没有下次运行」；引擎未确认的触发是「结果未知」，
 * 不是「已开始」；命令被拒绝与超时、引擎不可达、应答无法解析分别成句。
 *
 * `page.schedule.title` 与 `page.schedule.unavailable` 在 `page-frame.ts` 中，
 * 属于随页面框架引入的键。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageSchedule = {
  "page.schedule.loading": "正在读取排程任务…",
  "page.schedule.initial": "尚未读取任何排程任务。",
  "page.schedule.empty.title": "没有排程任务",
  "page.schedule.empty.hint": "用 schedule 命令创建的任务会出现在这里。",
  "page.schedule.error.title": "无法读取排程任务",
  "page.schedule.list.label": "排程任务",
  "page.schedule.action.load": "读取任务",
  "page.schedule.action.refresh": "刷新",
  "page.schedule.action.trigger": "立即运行",
  "page.schedule.action.pause": "暂停",
  "page.schedule.action.resume": "恢复",
  "page.schedule.action.delete": "删除",
  "page.schedule.action.runLog": "运行记录",
  "page.schedule.action.cancel": "取消",
  "page.schedule.action.confirmDelete": "删除该任务",
  "page.schedule.action.named": "{action}：{name}",
  "page.schedule.note.notWired": "此构建不提供{action}。",
  "page.schedule.note.busy": "正在等待引擎应答。",
  "page.schedule.row.nextRun": "下次运行：{when}",
  "page.schedule.row.nextRunNone": "没有下次运行",
  "page.schedule.row.nextRunUnknown": "下次运行未知",
  "page.schedule.row.expression": "排程表达式：{expression}",
  "page.schedule.row.timezone": "时区：{zone}",
  "page.schedule.type.prompt": "提示词",
  "page.schedule.type.command": "命令",
  "page.schedule.type.dream": "Dream",
  "page.schedule.type.unknown": "类型未知",
  "page.schedule.permission.standard": "标准",
  "page.schedule.permission.acceptEdits": "接受编辑",
  "page.schedule.permission.unrestricted": "无限制",
  "page.schedule.permission.unknown": "权限未知",
  "page.schedule.status.active": "启用中",
  "page.schedule.status.paused": "已暂停",
  "page.schedule.status.pausedAuto": "多次失败后已暂停",
  "page.schedule.status.fired": "已触发",
  "page.schedule.status.missed": "已错过",
  "page.schedule.status.cancelled": "已取消",
  "page.schedule.target.existing": "会话 {id}",
  "page.schedule.target.new": "一个新会话",
  "page.schedule.target.hidden": "一个新的隐藏会话",
  "page.schedule.target.unknown": "目标未知",
  "page.schedule.failure.invalid": "命令无法发送",
  "page.schedule.failure.notFound": "任务已不在引擎中",
  "page.schedule.failure.refused": "引擎拒绝了该命令",
  "page.schedule.failure.unsupported": "此引擎版本不支持该命令",
  "page.schedule.failure.unavailable": "无法连接引擎",
  "page.schedule.failure.timeout": "引擎未在时限内应答",
  "page.schedule.failure.malformed": "无法解析引擎的应答",
  "page.schedule.trigger.started": "运行已开始。",
  "page.schedule.trigger.runId": "运行 {id}",
  "page.schedule.trigger.unknown": "结果未知：引擎未确认本次运行。",
  "page.schedule.trigger.unknownHint": "请查看运行记录；再次触发就是第二次运行。",
  "page.schedule.trigger.blocked": "上次尝试的结果未知；再次运行前请查看运行记录。",
  "page.schedule.readback.failed": "写入已被接受，但无法读回该任务。",
  "page.schedule.readback.missing": "写入已被接受；请刷新以重新读取该任务。",
  "page.schedule.delete.title": "删除 {name}？",
  "page.schedule.delete.body": "引擎将删除该排程任务，且无法撤销。",
  "page.schedule.delete.done": "已删除 {name}。",
  "page.schedule.delete.gone": "{name} 已不存在。",
  "page.schedule.pause.done": "已暂停 {name}。",
  "page.schedule.resume.done": "已恢复 {name}。",
};
