/**
 * 记忆页正文。
 *
 * 共用记忆页绘制的文案，位于 `page.memory.` 前缀下。文案区分页面拒绝合并的状态：
 * 读取被拒绝不等于文件夹为空；文件被截断不等于文件完整；引擎接受了写入但未报告
 * 提交，不等于已提交；因 home、agent 或连接变化而清空的作用域，会说明是哪一种。
 *
 * `page.memory.title` 在 `page-frame.ts` 中，属于随页面框架引入的键；
 * `page.memory.notWired` 是与壳无关的「未接线」句。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageMemory = {
  "page.memory.filesTitle": "记忆文件",
  "page.memory.fileTitle": "文件",
  "page.memory.refresh": "刷新文件",
  "page.memory.readOnly": "只读",
  "page.memory.agentLabel": "Agent",
  "page.memory.noAgentTitle": "选择一个 agent",
  "page.memory.noAgentDescription": "记忆文件夹属于单个 agent。选择一个 agent 以读取其文件。",
  "page.memory.notWired": "当前构建尚未接入记忆文件夹。",
  "page.memory.listIdle": "尚未读取记忆文件夹。",
  "page.memory.loading": "正在读取记忆文件夹…",
  "page.memory.loadFailed": "无法读取记忆文件夹。",
  "page.memory.permissionDenied": "引擎拒绝访问该记忆文件夹。",
  "page.memory.emptyTitle": "没有记忆文件",
  "page.memory.emptyDescription": "该 agent 的记忆文件夹中没有文件。",
  "page.memory.memfsOffTitle": "记忆存储未启用",
  "page.memory.memfsOffDescription": "引擎报告该 agent 的记忆存储未启用，因此没有可列出的文件夹。",
  "page.memory.memfsUninitializedTitle": "记忆存储为空",
  "page.memory.memfsUninitializedDescription": "记忆存储已启用，引擎报告其中尚未创建任何文件。",
  "page.memory.listPartial": "此列表不完整：引擎中的条目多于本次读取到的数量。",
  "page.memory.totalLabel": "引擎报告的总数",
  "page.memory.systemTag": "系统",
  "page.memory.selectPrompt": "选择一个记忆文件以阅读。",
  "page.memory.fileLoading": "正在读取文件…",
  "page.memory.fileFailed": "无法读取该文件。",
  "page.memory.fileEmpty": "该记忆文件为空。",
  "page.memory.fileMissing": "引擎未返回该文件的内容。",
  "page.memory.truncatedTitle": "仅显示该文件的一部分",
  "page.memory.truncatedBody": "读取在文件结尾之前停止，因此下面的文本不完整。完整文件仍在磁盘上。",
  "page.memory.returnedLabel": "已显示字符数",
  "page.memory.binaryNote": "该文件以二进制数据存储，因此这里不以文本形式显示其内容。",
  "page.memory.editLabel": "文件内容编辑器",
  "page.memory.save": "保存更改",
  "page.memory.discard": "放弃更改",
  "page.memory.delete": "删除文件",
  "page.memory.working": "正在提交更改…",
  "page.memory.confirmWriteTitle": "要保存对该文件的更改吗？",
  "page.memory.confirmWriteBody":
    "写入会提交到记忆文件夹自己的 git 历史，之后 agent 会读取新内容。",
  "page.memory.confirmWriteKeep": "继续编辑",
  "page.memory.confirmWriteAction": "保存并提交",
  "page.memory.confirmDeleteTitle": "要删除该记忆文件吗？",
  "page.memory.confirmDeleteBody":
    "删除会提交到记忆文件夹自己的 git 历史，之后 agent 将找不到该文件。",
  "page.memory.confirmDeleteKeep": "保留文件",
  "page.memory.confirmDeleteAction": "删除并提交",
  "page.memory.saveAccepted": "引擎已接受写入。",
  "page.memory.saveNotCommitted": "引擎已接受写入，但未报告提交。",
  "page.memory.deleteAccepted": "引擎已接受删除。",
  "page.memory.deleteNotCommitted": "引擎已接受删除，但未报告提交。",
  "page.memory.committedLabel": "提交",
  "page.memory.committedUnreported": "引擎报告了提交，但未返回其标识。",
  "page.memory.actionFailed": "引擎拒绝了该请求。",
  "page.memory.actionFailedFallback": "引擎未报告原因。",
  "page.memory.historyTitle": "文件历史",
  "page.memory.historyLoading": "正在读取文件历史…",
  "page.memory.historyEmpty": "尚无提交涉及该文件。",
  "page.memory.historyFailed": "无法读取文件历史。",
  "page.memory.historyTruncatedTitle": "仅显示部分文件历史",
  "page.memory.historyTruncatedBody":
    "引擎报告存在比本次返回更早的提交，因此此历史不完整。此处未显示更早的提交。",
  "page.memory.commitBy": "提交者",
  "page.memory.clearedHomeTitle": "home 已变更",
  "page.memory.clearedAgentTitle": "agent 已变更",
  "page.memory.clearedConnectionTitle": "连接已重建",
  "page.memory.clearedScopeTitle": "记忆视图已清空",
  "page.memory.clearedBody":
    "先前作用域读取的文件已清空。它们不能显示在新作用域下；请等待新的读取。",
  "page.memory.disconnectedTitle": "引擎已断开连接",
  "page.memory.disconnectedBody": "与引擎的连接已断开，因此此前显示的记忆文件夹已清空。",
};
