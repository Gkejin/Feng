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
/** 状态摘要超过这么多字就裁中间并注明；留出余量给标记和下游 2000 字上限。 */
const SUMMARY_MAX_CHARS = 1800;
/** 状态行前面的列表、引用记号。 */
const LINE_MARKERS = /^(?:[-*+>•]|\d{1,3}[.)])\s*/u;
/** 状态行前面的加粗记号。 */
const BOLD_MARKERS = /^(?:\*\*|__)\s*/u;
/** 句中状态：做完／没做完（「没做完：原因」连原因一起留），全角半角冒号都认。 */
const STATUS_INLINE = /状态\s*[:：]\s*(?:没做完|未完成|做完|已完成|完成)/gu;

/** 去掉行首的列表、引用、加粗记号，认状态行时用。 */
function withoutMarkers(line) {
  let rest = String(line ?? '').trim();
  for (;;) {
    const next = rest.replace(LINE_MARKERS, '').replace(BOLD_MARKERS, '');
    if (next === rest) return rest;
    rest = next;
  }
}

/** 每行是否落在三个反引号／~~~ 围起来的代码块里；围栏行本身也算代码块，里面的「状态：」不当状态。 */
function fenceFlags(lines) {
  const flags = [];
  let fence = false;
  for (const line of lines) {
    if (/^\s*(?:\u0060{3}|~~~)/u.test(line)) {
      flags.push(true);
      fence = !fence;
      continue;
    }
    flags.push(fence);
  }
  return flags;
}

/** 一行里最后一处句中状态的位置，没有给 -1。 */
function inlineStatusAt(line) {
  const matches = [...String(line ?? '').matchAll(STATUS_INLINE)];
  return matches.length === 0 ? -1 : matches[matches.length - 1].index;
}

/** 超长裁中间并注明省了多少字。 */
function clipMiddle(summary) {
  if (summary.length <= SUMMARY_MAX_CHARS) return summary;
  const half = Math.floor(SUMMARY_MAX_CHARS / 2);
  return (
    summary.slice(0, half) +
    '\n（中间省略 ' +
    (summary.length - half * 2) +
    ' 字）\n' +
    summary.slice(-half)
  );
}

/** 最后一段正文：空行隔开的块里最后那块非空的。 */
function lastParagraph(text) {
  const blocks = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .split(/\n\s*\n/u)
    .map((block) => block.trim())
    .filter((block) => block !== '');
  return blocks[blocks.length - 1] ?? '';
}

/**
 * 成员最后一条回复里的交回摘要，和派满风一致：从后往前取最后一段带行首「状态：」的文字（全角半角冒号、
 * 列表／引用／加粗记号都认，代码块里的不算），段内句中又写了状态就从最后那处起截；没有行首状态行时认句中
 * 「状态：做完」「状态：没做完：原因」，从「状态」两字起截；都认不出才取最后一段正文前 500 字。
 * 超长裁中间并注明省了多少字。
 * @param {string} [text] 成员最后一条助手回复
 * @returns {string} 交回摘要，没有回复时为空串
 */
export function statusSummaryOf(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .split('\n');
  const fenced = fenceFlags(lines);

  let at = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (fenced[index]) continue;
    if (/^状态\s*[:：]/u.test(withoutMarkers(lines[index]))) {
      at = index;
      break;
    }
  }

  if (at >= 0) {
    const segment = lines.slice(at, at + 1 + STATUS_TAIL_LINES);
    const segmentFenced = fenced.slice(at, at + 1 + STATUS_TAIL_LINES);
    const lead = String(lines[at]).indexOf('状态');
    let cutLine = 0;
    let cutCol = -1;
    for (let index = segment.length - 1; index >= 0; index -= 1) {
      if (segmentFenced[index]) continue;
      const col = inlineStatusAt(segment[index]);
      if (col < 0 || (index === 0 && col <= lead)) continue;
      cutLine = index;
      cutCol = col;
      break;
    }
    const body = segment.slice(cutLine);
    if (cutCol >= 0) body[0] = body[0].slice(cutCol);
    body[0] = withoutMarkers(body[0])
      .replace(/\s*(?:\*\*|__)$/u, '')
      .trim();
    return clipMiddle(
      body
        .map((line, index) => (index === 0 ? line : line.trimEnd()))
        .join('\n')
        .trim(),
    );
  }

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (fenced[index]) continue;
    const col = inlineStatusAt(lines[index]);
    if (col < 0) continue;
    const body = [lines[index].slice(col), ...lines.slice(index + 1).map((line) => line.trimEnd())];
    return clipMiddle(body.join('\n').trim());
  }

  return lastParagraph(text).slice(0, FALLBACK_SUMMARY_CHARS);
}

/**
 * 交回里给人看的正文：去掉成员按派活规矩写的交回格式——`<think>` 思考段、行首「状态：…」那行
 * （列表／引用／加粗写法都认）、「说法提醒：…」那一段（到下一个空行为止）。代码块里的原样留。
 * 「做完了」通知、验收备注取摘要前先过这一遍，免得通知里只剩「状态：做完」或一段思考。
 * 和定时任务结果去格式的规矩一致（定时那边的同名规矩合进 main 后可合成一份）。
 * @param {string} [text] 成员最后一条助手回复
 * @returns {string} 去完是空的回空串
 */
export function handoffBodyOf(text) {
  const withoutThink = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .replace(/<think[^>]*>[\s\S]*?<\/think[^>]*>/giu, '');
  const lines = withoutThink.split('\n');
  const fenced = fenceFlags(lines);
  const kept = [];
  let skippingReminder = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fenced[index]) {
      skippingReminder = false;
      kept.push(line);
      continue;
    }
    const bare = withoutMarkers(line);
    if (/^说法提醒\s*[:：]/u.test(bare)) {
      skippingReminder = true;
      continue;
    }
    if (skippingReminder) {
      if (line.trim() === '') skippingReminder = false;
      continue;
    }
    if (/^状态\s*[:：]/u.test(bare)) continue;
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/** 交回状态行写着没做成的说法：没做完、未完成、没完成、卡住、做不了。 */
const NOT_DONE_STATUS = /^状态\s*[:：]\s*(?:没做完|未完成|没完成|卡住|做不了)/u;

/**
 * 成员交回里写明没做成（状态行是「状态：没做完：原因」「状态：卡住：……」）就回那一行，否则回空串。
 * 按会话结果收口时用：写着没做完的不能当做完验收（2026-12-15 风没有联网工具、写了「没做完」，
 * mcp-3088-1797328580356 照样被记成已完成）。
 * @param {string} [text] 成员最后一条助手回复
 * @returns {string}
 */
export function notDoneLineOf(text) {
  // 认最后一条行首状态行本身：摘要会从段里句中最后一处「状态：」起截，正文里引用别人的「状态：没做完」
  // 会被当成这一轮的状态。没有行首状态行才退回摘要（句中写的「状态：没做完：原因」）。
  const lines = String(text ?? '')
    .replace(/\r\n?/gu, '\n')
    .split('\n');
  const fenced = fenceFlags(lines);
  let line = '';
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (fenced[index]) continue;
    const bare = withoutMarkers(lines[index]);
    if (/^状态\s*[:：]/u.test(bare)) {
      line = bare.replace(/\s*(?:\*\*|__)$/u, '').trim();
      break;
    }
  }
  if (line === '') line = statusSummaryOf(text).split('\n')[0].trim();
  return NOT_DONE_STATUS.test(line) ? line : '';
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
