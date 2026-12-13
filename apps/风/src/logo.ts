// 风的文字标志：左边是「风」字的线框，右边是名字和一句定位。
// 只用 ASCII 画字形：中文系统的终端会把制表符、方块、间隔点这类「宽度不定」的字符画成两格宽，线条就错位了。
const GLYPH = [
  '    ________',
  '   |  \\  /  |',
  '   |   \\/   |',
  '   |   /\\   |',
  '  /   /  \\  |',
  ' /           \\__/',
];

// 文字从线框右边沿往右空四格起排，不按最长的底行算，免得离字形太远。
const FRAME_WIDTH = 13;
const GAP = '    ';

/** 拼出带版本号的标志；名字和定位排在字形第 3、4 行的右边。 */
export function renderLogo(version: string): string {
  const side = ['', '', `feng ${version}`, '风，应用内置的辅助蜂群', '', ''];
  return GLYPH.map((line, index) => {
    const text = side[index] ?? '';
    return text === '' ? line : `${line.padEnd(FRAME_WIDTH)}${GAP}${text}`;
  }).join('\n');
}
