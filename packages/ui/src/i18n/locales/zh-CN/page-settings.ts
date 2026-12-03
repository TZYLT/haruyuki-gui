/**
 * The settings page - the Chinese catalogue.
 *
 * Providers, models, agents, the permission tier and the working directory.
 *
 * One part of the Chinese catalogue; `zhCN` in `../zh-CN.js` spreads it. The
 * English part of the same name holds the reference key set, and `zh-CN.js`
 * alone enforces that the two agree.
 */

export const pageSettings = {
  // 设置页的文案。该页组合三个正文：设置与首启正文、召回索引、隐藏记录阅读器。
  // 第一个正文由宿主注入整包文案而不是读键，因此这里就是它的来源；后两个正文
  // 自带键集，把键一并放进目录才能被翻译到。
  "page.settings.title": "设置",
  "page.settings.firstRunTitle": "开始使用 Haruyuki",
  "page.settings.provider.title": "供应商",
  "page.settings.provider.hint":
    "供应商连接由引擎保存。本页只显示已保存的记录和宿主自己的检查结果，不会声称一条无法证明的实时连接。",
  "page.settings.provider.credentials": "凭据",
  "page.settings.provider.secretField": "API 密钥",
  "page.settings.provider.baseUrlField": "基础地址",
  "page.settings.provider.connect": "连接",
  "page.settings.provider.connecting": "正在连接…",
  "page.settings.provider.disconnect": "断开连接",
  "page.settings.provider.disconnecting": "正在断开…",
  "page.settings.provider.disconnectWarning":
    "这会移除该供应商已保存的凭据；已经发生的对话不会被删除。",
  "page.settings.provider.disconnectConfirm": "断开该供应商",
  "page.settings.provider.cancel": "保留",
  "page.settings.provider.configuredStored": "已保存的配置",
  "page.settings.provider.verifiedLive": "宿主已检查",
  "page.settings.provider.verificationFailed": "宿主检查失败",
  "page.settings.provider.verificationUnchecked": "宿主未检查",
  "page.settings.provider.empty": "引擎没有列出供应商",
  // 引擎 Home 区。这段文案此前是桌面端渲染层里的英文常量，中文界面会把整段
  // （包括「The engine home could not be read.」）画成英文。
  "page.settings.home.title": "引擎 Home",
  "page.settings.home.intro":
    "引擎把会话、Agent 和凭据放在同一个 Home 目录里。选择另一个文件夹只会先检查它；确认后引擎才会在那里重启。",
  "page.settings.home.currentLabel": "当前使用",
  "page.settings.home.standardLabel": "终端 Home",
  "page.settings.home.pickedLabel": "所选文件夹",
  "page.settings.home.apply": "使用该 Home",
  "page.settings.home.choose": "选择其他文件夹",
  "page.settings.home.checkAgain": "重新检查",
  "page.settings.home.reading": "正在读取当前 Home…",
  "page.settings.home.choosing": "正在等待文件夹选择…",
  "page.settings.home.confirming": "正在用该 Home 重启引擎…",
  "page.settings.home.readFailed": "引擎 Home 读取失败。",
  "page.settings.home.noStandard": "标准位置下没有找到终端 Home。",
  "page.settings.home.currentNote": "这是正在使用的 Home。",
  "page.settings.home.notAdoptable": "无法使用该文件夹。请选择另一个。",
  "page.settings.home.chosenNote": "已检查；确认前不会生效。",
  "page.settings.home.success": "引擎已用该 Home 重启：{home}",
  "page.settings.home.failedSpec": "引擎无法用该 Home 启动。",
  "page.settings.home.retry": "重试",
  "page.settings.home.detail": "宿主报告：{detail}",
  "page.settings.home.statusReady": "可以使用",
  "page.settings.home.statusMissing": "该文件夹还不存在",
  "page.settings.home.statusNotDirectory": "该路径不是文件夹",
  "page.settings.home.statusUnreadable": "该文件夹无法读取或写入",
  "page.settings.home.statusUnrecognised": "该文件夹里没有引擎数据",
  "page.settings.home.statusOccupied": "另一个引擎正在使用该文件夹",
  "page.settings.model.title": "模型",
  "page.settings.model.empty": "引擎没有列出模型",
  "page.settings.agent.title": "Agent",
  "page.settings.agent.empty": "还没有 Agent",
  "page.settings.agent.chosen": "已选",
  "page.settings.agent.personalityLabel": "预设",
  "page.settings.personality.memo": "备忘",
  "page.settings.personality.tutorial": "教程",
  "page.settings.personality.blank": "空白",
  "page.settings.personality.linus": "Linus",
  "page.settings.personality.kawaii": "Kawaii",
  "page.settings.agent.create": "创建 Agent",
  "page.settings.agent.creating": "正在创建…",
  "page.settings.agent.useAgent": "使用该 Agent 继续",
  "page.settings.agent.openConversation": "打开对话",
  "page.settings.failure.read": "设置读取失败。",
  "page.settings.failure.save": "引擎拒绝了这次更改。",
  // 引擎自己的理由。「更改被拒绝」这句本身不提供任何可操作信息。
  "page.settings.failure.detail": "引擎报告：{detail}",
  "page.settings.failure.effectUnconfirmed": "已发出，但之后的读取尚未确认。",
  "page.settings.failure.applyKept": "引擎保留了原来的值。",
  "page.settings.failure.retry": "重试",
  "page.settings.session.title": "会话设置",
  "page.settings.session.scopeLabel": "会话",
  "page.settings.session.staleDiscarded": "为另一个会话迟到的回答已被丢弃",
  "page.settings.session.cwdLabel": "工作目录",
  "page.settings.session.cwdApply": "使用该目录",
  "page.settings.session.cwdApplying": "正在应用…",
  "page.settings.session.toolsetLabel": "工具集",
  "page.settings.session.toolsetApply": "使用该工具集",
  "page.settings.session.toolsetApplying": "正在应用…",
  "page.settings.session.toolsetAbsent": "引擎没有报告工具集目录",
  "page.settings.session.toolsetUnreadable": "工具集目录读取失败",
  "page.settings.permission.label": "权限级别",
  "page.settings.permission.unknown": "该会话没有报告级别",
  "page.settings.permission.readOnly": "本视图不更改该级别。",
  "page.settings.permission.scopeNote": "终端会话有自己的级别；在那里更改不会移动本会话。",
  "page.settings.permission.rulesLabel": "权限规则",
  "page.settings.permission.rulesNone": "当前没有生效的规则",
  "page.settings.permission.rulesUnreadable": "规则读取失败",
  "page.settings.permission.allowAllTitle": "所有工具请求都直接允许，不再询问",
  "page.settings.permission.allowAllBody":
    "该会话报告的级别会直接执行每个工具请求，因此该 Agent 不会出现审批提示。",
  "page.settings.permission.allowAllOnce": "每个 Agent 只显示一次",
  "page.settings.permission.allowAllDismiss": "知道了",
  "page.settings.permission.allowAllDismissing": "正在关闭…",
  "page.settings.permission.allowAllDismissFailed": "未能记录这次确认，因此提示会保留。",
  // 级别编辑器是宿主选择性提供的：提供这一包的宿主在引擎报告会话未锁定时会得到控件。
  // 下面这句警告是读者与“此后不再询问”的级别之间唯一的说明，不弱化为泛泛的二次确认。
  "page.settings.tier.apply": "更改级别",
  "page.settings.tier.applying": "正在更改…",
  "page.settings.tier.allowAllWarning":
    "此后每个工具请求都会直接执行、不再询问，本会话没有可以撤销它的开关。",
  "page.settings.tier.allowAllConfirm": "允许所有请求",
  "page.settings.tier.strict": "对一切都询问",
  "page.settings.tier.standard": "变更时询问",
  "page.settings.tier.acceptEdits": "允许文件编辑",
  "page.settings.tier.unrestricted": "允许一切",
};
