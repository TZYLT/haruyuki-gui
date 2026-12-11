/**
 * 共用文件树。
 *
 * 文件树在 `page.files.` 下绘制的文案：树的读屏名称、它可读取的两个来源，
 * 以及它可以处于的每种状态各一对句子。这些状态来自存储层而不是某一密度：
 * 窄卡片与页面绘制同一棵树，因此“系统拒绝访问此文件夹”只能有一句话，
 * 而不是各自演化出两种写法。
 *
 * 后四个键属于桌面壳的文件界面而不是共用文件树：定位动作、空选择提示，以及
 * 定位可能给出的两种答复。它们与本树同属一个命名空间，放在这里可以让一条
 * 目录项覆盖整个界面。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageFiles = {
  "page.files.treeLabel": "文件夹树",
  "page.files.sourceProject": "项目",
  "page.files.sourceMemory": "记忆",
  "page.files.loading": "正在读取此文件夹…",
  "page.files.emptyTitle": "此文件夹为空",
  "page.files.emptyBody": "文件夹已读取，其中没有任何条目。",
  // 读取结果与文件夹自己报出的条目数矛盾，以及读取结果让当前构建无法区分「空」与
  // 「什么都没返回」。前者带上数量，因为数量正是画出这句话的原因。
  "page.files.unreadableTitle": "此文件夹的一部分无法读取",
  "page.files.unreadableBody":
    "该文件夹报告有 {count} 个条目，但本次读取没有返回其中任何一个，因此这里不显示其内容。",
  "page.files.unknownTitle": "没有可显示的条目",
  "page.files.unknownBody": "已读取该文件夹，返回的条目为空。当前构建无法确认它是否为空。",
  "page.files.osPermissionTitle": "系统拒绝访问此文件夹",
  "page.files.osPermissionBody": "操作系统拒绝访问该文件夹，因此无法在此读取其内容。",
  "page.files.agentPermissionTitle": "此 Agent 不能读取此文件夹",
  "page.files.agentPermissionBody":
    "Agent 的权限规则拒绝了读取。请在 Agent 权限中授予访问权限，以查看此文件夹。",
  "page.files.truncatedTitle": "仅显示此文件夹的一部分",
  "page.files.truncatedBody":
    "读取在引擎的条目上限处停止，因此此文件夹中还有未列出的条目。展开文件夹不会显示其余条目。",
  "page.files.failedTitle": "无法读取此文件夹",
  "page.files.failedBody": "读取在文件夹响应之前失败。请重试。",
  "page.files.unavailableTitle": "此来源未连接",
  "page.files.unavailableBody": "此来源未接入数据源，因此没有可读取的内容。",
  "page.files.retry": "重试",
  "page.files.locate": "在文件树中定位",
  "page.files.selectedNone": "未选择文件",
  "page.files.locateMissing": "该路径不在文件树中。",
  "page.files.locateFailed": "无法定位该路径。",
};
