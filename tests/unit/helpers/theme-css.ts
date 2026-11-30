import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STYLES = new URL('../../../apps/ui/src/styles/', import.meta.url);
const IMPORT_LINE = /^@import\s+'([^']+)';\s*$/gm;

function read(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, STYLES)), 'utf8');
}

/**
 * 界面实际生效的整份令牌：tokens.css 引入的三套主题按引入顺序在前，tokens.css 自己的共用基线在后。
 * 主题拆成三份文件以后，只读 tokens.css 会漏掉全部主题取值。
 */
export function readThemeCss(): string {
  const tokens = read('tokens.css');
  const imports = [...tokens.matchAll(IMPORT_LINE)].map((match) => match[1] ?? '');
  return [...imports.map(read), tokens.replace(IMPORT_LINE, '')].join('\n');
}
