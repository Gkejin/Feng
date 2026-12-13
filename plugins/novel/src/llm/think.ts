/**
 * 流式过滤思考内容：去掉 <think>…</think>，标签被拆在两段里也能处理。
 * 只缓存可能是标签开头的那几个字符，其余立刻放行，界面不会卡。
 */
const OPEN = '<think>';
const CLOSE = '</think>';

export class ThinkFilter {
  private inThink = false;
  private hold = '';

  push(chunk: string): string {
    let s = this.hold + chunk;
    this.hold = '';
    let out = '';
    for (;;) {
      if (this.inThink) {
        const i = s.toLowerCase().indexOf(CLOSE);
        if (i === -1) {
          this.hold = partialSuffix(s, CLOSE);
          return out;
        }
        s = s.slice(i + CLOSE.length);
        this.inThink = false;
      } else {
        const i = s.toLowerCase().indexOf(OPEN);
        if (i === -1) {
          const keep = partialSuffix(s, OPEN);
          out += s.slice(0, s.length - keep.length);
          this.hold = keep;
          return out;
        }
        out += s.slice(0, i);
        s = s.slice(i + OPEN.length);
        this.inThink = true;
      }
    }
  }

  /** 流结束：放出缓存（不在思考块里时）。 */
  flush(): string {
    const h = this.inThink ? '' : this.hold;
    this.hold = '';
    return h;
  }
}

/** s 的结尾若是 tag 的前缀，返回这段前缀。 */
function partialSuffix(s: string, tag: string): string {
  const low = s.toLowerCase();
  for (let n = Math.min(tag.length - 1, s.length); n > 0; n -= 1) {
    if (tag.startsWith(low.slice(-n))) return s.slice(-n);
  }
  return '';
}
