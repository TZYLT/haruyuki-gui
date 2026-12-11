/**
 * 项目文件查看页。
 *
 * 共享查看页在 `page.viewer.` 前缀下绘制的句子：标题、读取结束前的状态，以及
 * 页面拒绝合并的四类失败。“文件不存在”“引擎拒绝访问”“文件过大”与“传输失败”
 * 是不同的事实；让读者去重试一次权限拒绝，等于说错了话，因此每一类都有自己的
 * 标题与正文，而不是共用一句“无法打开”。
 *
 * 截断读取也是独立状态：标题下的文本是真实但不完整的内容，而不是空文件，
 * 完整文件仍在磁盘上。
 *
 * 中文目录的一部分；各分片在 `../zh-CN.js` 中汇总，键集与英文目录逐一对应。
 */

export const pageViewer = {
  "page.viewer.title": "项目文件",
  "page.viewer.emptyTitle": "未打开文件",
  "page.viewer.emptyDescription": "从文件树中打开一个文件，即可在此阅读。",
  "page.viewer.unavailableTitle": "未接入文件读取器",
  "page.viewer.unavailableDescription": "此外壳没有文件读取器，因此无法在此打开项目文件。",
  "page.viewer.loading": "正在打开文件…",
  "page.viewer.locateAction": "在文件树中定位",
  "page.viewer.pathLabel": "路径",
  "page.viewer.missingTitle": "此文件不存在",
  "page.viewer.missingBody": "该路径未指向此项目中的任何文件。",
  "page.viewer.permissionTitle": "引擎拒绝访问此文件",
  "page.viewer.permissionBody": "此账号不能读取该路径。",
  "page.viewer.tooLargeTitle": "此文件过大，无法打开",
  "page.viewer.tooLargeBody": "文件大小超过此视图可打开的上限。",
  "page.viewer.transportTitle": "无法打开文件",
  "page.viewer.transportBody": "引擎未说明原因。",
  "page.viewer.truncatedTitle": "仅显示此文件的一部分",
  "page.viewer.truncatedBody": "读取在文件末尾之前停止，因此下方文本不完整。完整文件仍在磁盘上。",
  "page.viewer.emptyFile": "此文件为空。",
  "page.viewer.binaryNote": "此文件不是文本，且此视图不会将其作为图片打开，因此不显示其内容。",
  "page.viewer.imageAlt": "已打开文件的预览",
};
