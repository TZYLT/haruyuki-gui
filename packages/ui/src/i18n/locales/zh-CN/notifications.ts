/**
 * 编辑器壳的通知。
 *
 * VS Code 扩展为每类事件弹出一条原生消息：等待回答的审批、失败或被跳过的排程运行、
 * 已完成的梦境运行、断开或意外停止的引擎，以及比当前构建更新的版本。每类事件回答
 * 不同的问题、携带不同的事实（数量、任务名、版本对），因此各自一句，而不是把类型
 * 塞进同一句话里。
 *
 * 按钮标签也放在这里。没有名字的动作不成为动作，而标签正是点击原生消息时返回的值；
 * 把它放在句子旁边，两者才会一起翻译。
 *
 * `common.notifications.` 属于整个壳而不是某一页：消息出现在编辑器自己的界面上，
 * 与面板当前停在哪一页无关。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const notifications = {
  // 中文只用 other，见中文目录开头的说明；复数分支里用 # 表示数量，与英文同一写法。
  "common.notifications.approvalPending": "{count, plural, other {有 # 个审批请求等待你的答复。}}",
  "common.notifications.scheduleRunFailed": "定时任务 {name} 失败。",
  "common.notifications.scheduleRunSkipped": "定时任务 {name} 已被跳过。",
  "common.notifications.dreamCompleted": "一次梦境运行已完成。",
  "common.notifications.engineDisconnected": "Haruyuki 引擎已断开。",
  "common.notifications.engineCrashed": "Haruyuki 引擎意外停止。",
  "common.notifications.updateAvailable": "Haruyuki {latest} 已可用；当前构建为 {current}。",
  "common.notifications.actionOpenConversation": "打开会话",
  "common.notifications.actionOpenSchedule": "打开排程",
  "common.notifications.actionReconnect": "重连",
  "common.notifications.actionOpenLogs": "查看日志",
  "common.notifications.actionTakeOverHome": "接管这个目录",
  "common.notifications.actionOpenRelease": "打开发布页",
};
