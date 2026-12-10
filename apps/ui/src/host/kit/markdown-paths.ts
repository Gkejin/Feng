/**
 * 成员正文里的本机路径：认出来换成能点的路径（画布参考包第 5 节第一处）。
 * 只认绝对路径（盘符、\\ 开头、/ 开头且至少两段）；行内代码整段是路径的也算；代码块不动（那是给人复制的命令）。
 * 行内代码像相对路径的（带分隔符、末段有扩展名）也包一层，点不开，只悬停说明为什么。
 * 这里只改 Markdown 语法树，画成什么由 Markdown.tsx 的 feng-path 组件定。
 */

/** 语法树里的一个节点，只看用得到的几样。 */
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

/** 路径后面常跟的标点，不算路径的一部分。 */
const TRAILING = /[.,;:!?)\]}'"，。；：！？、）】」』”’]+$/u;

/** 路径里不会有的字：空白、引号、尖括号、竖线、星号、问号、中文标点。 */
const STOP = String.raw`\s"'<>|*?，。；：！？、（）()【】「」『』“”‘’`;

/** 正文里的绝对路径：盘符开头、\\ 开头，或前面是开头、空白、括号、引号、冒号的 /a/b 这种。 */
const ABSOLUTE_IN_TEXT = new RegExp(
  [
    // 盘符前面不能挨着字母数字：「https://」里的「s:/」不是盘符。
    String.raw`(?<![A-Za-z0-9])[A-Za-z]:[\\/][^${STOP}]*`,
    String.raw`\\\\[^${STOP}\\]+\\[^${STOP}]*`,
    String.raw`(?<=^|[\s（(“"'：:])\/(?:[^${STOP}/]+\/)+[^${STOP}/]*`,
  ].join('|'),
  'gu',
);

/** 整段是绝对路径（行内代码用）：和 preview/store.ts 的 isAbsoluteLocalPath 同一口径，再要求没有空白。 */
export function isAbsolutePath(value: string): boolean {
  const text = value.trim();
  return /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\|\/[^/\s]+\/)/u.test(text) && !/\s/u.test(text);
}

/** 像相对路径：带 / 或 \ 分隔、末段有扩展名、没有空白，也不是网址。 */
export function looksLikeRelativePath(value: string): boolean {
  const text = value.trim();
  if (text === '' || /\s/u.test(text) || /^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return false;
  if (isAbsolutePath(text)) return false;
  return /[\\/]/u.test(text) && /\.[A-Za-z0-9]{1,8}$/u.test(text);
}

/** 把一段正文切成文字和路径几段；路径尾巴上的标点还给文字。 */
export function splitPaths(
  text: string,
): { readonly kind: 'text' | 'path'; readonly value: string }[] {
  const parts: { kind: 'text' | 'path'; value: string }[] = [];
  let at = 0;
  for (const match of text.matchAll(ABSOLUTE_IN_TEXT)) {
    const raw = match[0];
    const path = raw.replace(TRAILING, '');
    const start = match.index ?? 0;
    // 只剩盘符或一两个字的（比如「C:\」）不算路径。
    if (path.length < 4) continue;
    if (start > at) parts.push({ kind: 'text', value: text.slice(at, start) });
    parts.push({ kind: 'path', value: path });
    at = start + path.length;
  }
  if (at < text.length) parts.push({ kind: 'text', value: text.slice(at) });
  return parts;
}

function pathNode(path: string, children: MdNode[], relative: boolean): MdNode {
  return {
    type: 'fengPath',
    children,
    data: {
      hName: 'feng-path',
      hProperties: { dataPath: path, ...(relative ? { dataRelative: 'true' } : {}) },
    },
  };
}

/** 不往里找的节点：代码块、已经是链接的、链接引用。 */
const SKIP = new Set(['code', 'link', 'linkReference', 'fengPath', 'html']);

function transform(node: MdNode): void {
  const children = node.children;
  if (children === undefined) return;
  const next: MdNode[] = [];
  for (const child of children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      for (const part of splitPaths(child.value)) {
        next.push(
          part.kind === 'text'
            ? { type: 'text', value: part.value }
            : pathNode(part.value, [{ type: 'text', value: part.value }], false),
        );
      }
      continue;
    }
    if (child.type === 'inlineCode' && typeof child.value === 'string') {
      const value = child.value.trim();
      if (isAbsolutePath(value)) next.push(pathNode(value, [child], false));
      else if (looksLikeRelativePath(value)) next.push(pathNode(value, [child], true));
      else next.push(child);
      continue;
    }
    if (!SKIP.has(child.type)) transform(child);
    next.push(child);
  }
  node.children = next;
}

/** remark 插件：正文和行内代码里的路径换成 feng-path 节点。 */
export function remarkLocalPaths() {
  return (tree: MdNode): void => {
    transform(tree);
  };
}
