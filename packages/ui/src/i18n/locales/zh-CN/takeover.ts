/**
 * 接管对话框自身的措辞。
 *
 * 当另一个 Haruyuki 窗口占用引擎目录时，桌面主进程会弹出原生询问，冲突页也会显示
 * 相同的事实。关于接管本身的话——它做什么、以什么理由拒绝——属于
 * `error.runtimeHome*` 键，因为同一条拒绝也会作为错误显示给失去目录的窗口。这里放的
 * 是对话框的界面文字：字段标签、壳的名字、只有持有者对话框才画的短提示，以及
 * VS Code 接管命令在无法启动流程时给出的四种答复。
 *
 * 这四种答复不是接管本身的错误：目录本来就空闲、当前构建无法使用它、读者先选择了
 * 另一个目录、还有一次切换正在进行。把它们放在这里，与提问的对话框写在一起，而不是
 * 另造一套拒绝措辞。
 *
 * 与菜单的 `common.menu.*` 同理，`common.takeover.` 属于整个壳：两个壳都拥有一个不是
 * 页面的界面。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const takeover = {
  // 对话框在说哪件事。
  "common.takeover.title": "这个引擎目录正在被使用",
  "common.takeover.summary": "另一个 Haruyuki 窗口正在使用这个目录。",
  "common.takeover.home": "目录",
  // 持有者记录的事实，每项一个标签。没人记录的事就说未记录，而不是画成空白。
  "common.takeover.holderShell": "壳",
  "common.takeover.holderHostPid": "宿主进程",
  "common.takeover.holderEnginePid": "引擎进程",
  "common.takeover.holderStartedAt": "开始时间",
  "common.takeover.holderHeartbeatAt": "最近心跳",
  "common.takeover.holderStale": "占用者已停止响应，其占用记录可以被回收。",
  // “占用者还在吗”的另外两句话。`stale` 是锁对心跳停止的判定；这两句说的是没有该判定
  // 时页面能报告的事实，来自锁测得的存活状态。旧记录两者都答不了，所以它有自己的句子。
  "common.takeover.holderAlive": "占用者仍在运行，目录仍被它占用。",
  "common.takeover.holderGone": "占用进程已不再运行，它留下的占用记录可以被回收。",
  // 在占用记录写明引擎之前写下的旧记录，留不下可比较、可停止的进程，因此页面的答复就是
  // 读者自己能做到的事：手动关闭另一个窗口。写成指令而不是拒绝，因为页面并不画执行它的按钮。
  "common.takeover.legacyNoTakeOver": "请手动关闭另一个 Haruyuki 窗口；这个目录无法被安全接管。",
  "common.takeover.shellDesktop": "Haruyuki 桌面版",
  "common.takeover.shellVscode": "Haruyuki VS Code 版",
  "common.takeover.shellUnknown": "未知壳",
  "common.takeover.notRecorded": "未记录",
  // 二次确认要点名它要停止的进程；只说“引擎”就是在陈述读者看不见的进程。
  "common.takeover.confirmMessage": "这会停止引擎进程 {enginePid}。",
  "common.takeover.staleDetail": "上一个 Haruyuki 已停止响应，其遗留的占用记录已被回收。",
  "common.takeover.alreadyGone": "记录的引擎已不存在，现在可以使用该目录了。",
  // 接管命令在启动流程之前给出的四种答复。
  "common.takeover.noHolder": "没有其他 Haruyuki 正在使用这个引擎目录。",
  "common.takeover.notConfigured": "当前构建无法接管另一个窗口的引擎目录。",
  "common.takeover.notCurrent": "该目录不是此窗口将要使用的引擎主目录。请先把它设为主目录。",
  "common.takeover.busy": "另一个主目录切换仍在进行。等它结束后再试。",
};
