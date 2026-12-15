/** 功能文件所在目录（每个单元功能的唯一出处）。 */
export const FEATURE_DIR: string;
/** 目录入口页名。 */
export const INDEX_PAGE: string;
/** 生成的文档放在仓库里的哪个目录。 */
export const OUT_DIR: string;
/** 去掉注释记号，按空行分段，取第一段并成一行。 */
export function commentSummary(raw: string): string;
/** 一个源码文件的开头说明和导出（名字、种类、源码起始行号、一句说明）。 */
export function describeSource(
  file: string,
  text: string,
): {
  summary: string;
  exports: { name: string; kind: string; line: number; doc: string }[];
};
/** 一份文件里 ctx.emit / ctx.on 的事件名（常量换成字面值）、行号、上面紧挨着的注释第一句。 */
export function eventRefs(
  file: string,
  text: string,
  contractNames?: Map<string, string>,
): { kind: string; name: string; line: number; doc: string }[];

/** 读取指定二级标题的可见正文；忽略代码围栏和 HTML 注释。 */
export function readmeSectionText(text: string, title: string): string;
/** 要生成的全部页面：相对 docs/代码结构/ 的路径 → 正文。 */
export function renderDocs(repoRoot: string): Map<string, string>;
/** 生成的和仓库里的哪些对不上：缺的、内容不同的、多出来的。 */
export function staleDocs(repoRoot: string): string[];
/** 写出全部页面，删掉对不上任何单元的旧页；返回页数。 */
export function writeDocs(repoRoot: string): number;
/** 这次暂存的文件管得着这一页吗（页路径相对 docs/代码结构/，文件相对仓库根）。 */
export function pageTouchedBy(path: string, files: readonly string[]): boolean;
/** 提交钩子用：和这次改动有关、对不上的页挡；只是别人没生成的页只提醒。 */
export function staleDocsForStaged(
  repoRoot: string,
  files: readonly string[],
): { blocking: string[]; others: string[] };
