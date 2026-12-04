/** 派活侧交付收集：git 给改动和差异，受控 fs 只补读本次新文件。 */
import {
  buildArtifacts,
  diffText,
  MAX_NEW_FILE_BYTES,
  MAX_TOTAL_DIFF_CHARS,
} from '@feng/contracts';

function isBinary(text) {
  return String(text).includes('\0');
}

/** 状态行连同其后最多这么多行作交回摘要。 */
const STATUS_TAIL_LINES = 20;
/** 没有状态行时取最后一段前这么多字。 */
const FALLBACK_SUMMARY_CHARS = 500;
/** 状态行前面的列表、引用记号。 */
const LINE_MARKERS = /^(?:[-*+>•]|\d{1,3}[.)])\s*/u;
/** 状态行前面的加粗记号。 */
const BOLD_MARKERS = /^(?:\*\*|__)\s*/u;

/** 去掉行首的列表、引用、加粗记号，认状态行时用。 */
function withoutMarkers(line) {
  let rest = String(line ?? '').trim();
  for (;;) {
    const next = rest.replace(LINE_MARKERS, '').replace(BOLD_MARKERS, '');
    if (next === rest) return rest;
    rest = next;
  }
}

/** 最后一段正文：空行隔开的块里最后那区块链非空的。 */
function lastParagraph(text) {
  const blocks = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .split(/\n\s*\n/u)
    .map((block) => block.trim())
    .filter((block) => block !== '');
  return blocks[blocks.length - 1] ?? '';
}

/**
 * 成员最后一条回复里的交回摘要：取第一条以「状态：」开头的行（全角半角冒号都认，
 * 前面带列表、引用、加粗记号也认），连同其后最多 20 行；没有状态行就取最后一段正文前 500 字。
 * @param {string} [text] 成员最后一条助手回复
 * @returns {string} 交回摘要，没有回复时为空串
 */
export function statusSummaryOf(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const body = withoutMarkers(lines[index]);
    if (!/^状态\s*[:：]/u.test(body)) continue;
    const head = body.replace(/\s*(?:\*\*|__)$/u, '').trim();
    const tail = lines
      .slice(index + 1, index + 1 + STATUS_TAIL_LINES)
      .map((line) => line.trimEnd());
    return [head, ...tail].join('\n').trim();
  }
  return lastParagraph(text).slice(0, FALLBACK_SUMMARY_CHARS);
}

/**
 * changedFiles：程序从 git 状态／起点差异收来的相对路径。
 * addedFiles：其中本次新生成的文件；root：这件实际工作目录。
 * reply：成员最后一条助手回复，交回摘要从它抽（statusSummaryOf）。
 */
export async function collectDelivery({
  changedFiles,
  addedFiles,
  root,
  base,
  git,
  size,
  readText,
  reply = '',
}) {
  const files = [...new Set(changedFiles)];
  const artifacts = buildArtifacts(root, addedFiles);
  const diffs = {};
  let remaining = MAX_TOTAL_DIFF_CHARS;
  for (const path of files) {
    let text = await git([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '-U3',
      ...(base === '' ? [] : [base]),
      '--',
      path,
    ]);
    // 未跟踪的新文件不在 git diff 里；只通过注入的受控读接口取内容。
    if (text === '' && addedFiles.includes(path)) {
      // 先看大小再读：超限的新文件不进内存，交付里只记一句说明。
      const bytes = await size(path);
      if (bytes > MAX_NEW_FILE_BYTES) {
        text = `（新文件 ${Math.ceil(bytes / 1024)} KB，太大不展开）\n`;
      } else {
        const content = await readText(path);
        text = isBinary(content)
          ? '（二进制新文件，不展开内容）\n'
          : content
              .split(/\r?\n/u)
              .map((line) => `+${line}`)
              .join('\n');
      }
    }
    if (isBinary(text)) text = '（二进制文件，不展开内容）\n';
    const limited = diffText(text, remaining);
    if (limited.text !== '' || addedFiles.includes(path)) diffs[path] = limited.text;
    remaining -= limited.text.length;
  }
  return { changedFiles: files, artifacts, diffs, summary: statusSummaryOf(reply) };
}
