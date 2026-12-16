/**
 * 块的中文叫法和一句话说明：清单、提示、「添加到会话」、成员工具里是同一套词。
 */
import type { NodeKind } from './api';

const NAMES: Readonly<Record<NodeKind, string>> = {
  text: '文字块',
  image: '图片块',
  vector: '矢量块',
  video: '视频块',
};

export function blockName(kind: NodeKind | undefined): string {
  return NAMES[kind ?? 'text'];
}

/** 文字块取前 200 个字；有素材的给素材相对路径，裁剪过、加过字、截过时间的顺带说一句。 */
export function describeBlock(node: {
  readonly type?: NodeKind;
  readonly data: Record<string, unknown>;
}): string {
  const data = node.data;
  if ((node.type ?? 'text') === 'text') {
    const text = typeof data['text'] === 'string' ? data['text'].trim() : '';
    if (text === '') return '（空）';
    return text.length > 200 ? `${text.slice(0, 200)}……` : text;
  }
  const notes: string[] = [];
  if (typeof data['crop'] === 'object' && data['crop'] !== null) notes.push('裁剪过');
  if (Array.isArray(data['labels']) && data['labels'].length > 0) {
    notes.push(`图上加了 ${data['labels'].length} 处字`);
  }
  const trim = data['trim'];
  if (typeof trim === 'object' && trim !== null) {
    const record = trim as Record<string, unknown>;
    const start = typeof record['start'] === 'number' ? record['start'] : 0;
    const end = typeof record['end'] === 'number' ? `${record['end']} 秒` : '结尾';
    notes.push(`只用 ${start} 秒到 ${end}`);
  }
  const src = typeof data['src'] === 'string' ? data['src'] : '';
  return notes.length === 0 ? src : `${src}（${notes.join('，')}）`;
}
