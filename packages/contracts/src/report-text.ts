const ENGLISH_THOUGHT =
  /(?:^|[\s.])(?:Let's|Let me|Need|Now|I'll|I need|We can|Maybe|Could|Should)\b/i;

function maskCode(text: string): string {
  const chars = text.split('');
  let inFence = false;
  let position = 0;
  for (const line of text.split('\n')) {
    const lead = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    const fence = /^(```|~~~)/.test(line.slice(lead));
    if (fence || inFence) {
      for (let index = position; index < position + line.length; index += 1) chars[index] = ' ';
    }
    if (fence) inFence = !inFence;
    position += line.length + 1;
  }
  let index = 0;
  while (index < chars.length) {
    if (chars[index] !== '`') {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < chars.length && chars[end] !== '`') end += 1;
    if (end === chars.length) break;
    for (let cursor = index; cursor <= end; cursor += 1) {
      if (chars[cursor] !== '\n') chars[cursor] = ' ';
    }
    index = end + 1;
  }
  return chars.join('');
}

function reportStart(text: string): number {
  const masked = maskCode(text);
  const lines = masked.split('\n');
  const starts: number[] = [];
  let position = 0;
  for (const line of lines) {
    starts.push(position);
    position += line.length + 1;
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const lead = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    if (!/^#{1,6}[ \t][^\n]*?报告/.test(line.slice(lead))) continue;
    let startLine = index;
    let previous = index - 1;
    if (previous >= 0 && !(lines[previous] ?? '').trim()) previous -= 1;
    if (previous >= 0) {
      const candidate = (lines[previous] ?? '').trim();
      const chinese = (candidate.match(/[\u4e00-\u9fff]/g) ?? []).length;
      const latin = (candidate.match(/[A-Za-z]/g) ?? []).length;
      if (
        candidate.length <= 30 &&
        chinese > 0 &&
        chinese >= latin &&
        /[。！？]$/.test(candidate) &&
        ENGLISH_THOUGHT.test(masked.slice(0, starts[previous] ?? 0))
      ) {
        startLine = previous;
      }
    }
    return starts[startLine] ?? 0;
  }
  for (const match of masked.matchAll(/#{1,6}[ \t][^\n]*?报告/g)) {
    if (match.index > 0 && ENGLISH_THOUGHT.test(masked.slice(0, match.index))) return match.index;
  }
  return -1;
}

/** 去掉混进正文的思考段；代码块里的标记不算。 */
export function cleanReportText(value: unknown): string {
  const text = typeof value === 'string' ? value : '';
  const masked = maskCode(text);
  const closes = [...masked.matchAll(/<\/think[^>]*>/gi)];
  let start = 0;
  if (closes.length > 0) {
    const last = closes.at(-1);
    if (last !== undefined) start = (last.index ?? 0) + last[0].length;
  } else if (/<think[^>]*>/i.test(masked)) {
    return '';
  }
  const at = reportStart(text.slice(start));
  return at >= 0 ? text.slice(start + at) : text.slice(start);
}
