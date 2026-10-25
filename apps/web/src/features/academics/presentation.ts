/** Display-only cleanup requested by the owner. Stored names, IDs and import bookkeeping remain intact. */
export function academicDisplayText(value: string): string {
  return value
    .replace(/^【示例】\s*/, '')
    .replace(/\s*[（(](?:虚构|示例地点)[）)]\s*$/, '')
    .replace(/^(?:示例数据，仅用于界面预览，不是学校实际安排。|示例学习安排。)\s*/, '')
    .replace('示例进度按真实叶子任务状态计算。', '')
    .replace('示例内容不代表任何学校真实地点或官方介绍。', '')
    .replace('此记录不是学校发布的考试通知。', '')
    .replace('仅为日历与考试视图展示。', '')
    .replace('不使用示例数字冒充实验结果。', '')
    .replace('示例测验时间为', '测验时间为')
    .trim();
}

export const academicDisplayTags = (tags: string[]) => tags.filter(tag => tag !== '示例数据');

/** An unchanged displayed field must not become an accidental database rename/description rewrite. */
export function academicSubmittedText(value: string, original?: string): string {
  return original !== undefined && value === academicDisplayText(original) ? original : value;
}

export function academicSubmittedTags(tags: string[], original?: string[]): string[] {
  return original && JSON.stringify(tags) === JSON.stringify(academicDisplayTags(original)) ? original : tags;
}
