import { describe, expect, it } from 'vitest';
import { FULL } from '../../plugins/canvas/client/ui/crop';
import { MAX_SIDE, fileNameFor, outputSize, safeStem } from '../../plugins/canvas/client/ui/export';

describe('safeStem 文件名主干', () => {
  it('Windows 不认的九个字符各换成一个「-」', () => {
    expect(safeStem('a<>:"/\\|?*b')).toBe('a---------b');
    expect(safeStem('<')).toBe('-');
    expect(safeStem('a*b')).toBe('a-b');
  });

  it('控制字符也换成「-」', () => {
    expect(safeStem('a\u0000b\u001fc\u001fd')).toBe('a-b-c-d');
  });

  it('去首尾空格，也去结尾的点和空格', () => {
    expect(safeStem('  命名  ')).toBe('命名');
    expect(safeStem('命名...')).toBe('命名');
    expect(safeStem('命名 . .')).toBe('命名');
    // 中间的点和空格是有用的，留着
    expect(safeStem('命名 .txt')).toBe('命名 .txt');
    expect(safeStem('命名. 2')).toBe('命名. 2');
  });

  it('清完空了回「画布」', () => {
    expect(safeStem('')).toBe('画布');
    expect(safeStem('   ')).toBe('画布');
    expect(safeStem('...')).toBe('画布');
    expect(safeStem(' . . ')).toBe('画布');
  });

  it('超过 60 字截到 60，正好 60 字不截', () => {
    expect(safeStem('a'.repeat(61))).toBe('a'.repeat(60));
    expect(safeStem('图'.repeat(61))).toBe('图'.repeat(60));
    expect(safeStem('a'.repeat(60))).toBe('a'.repeat(60));
  });
});

describe('fileNameFor 导出文件名', () => {
  it('只一张时不带序号', () => {
    expect(fileNameFor('画布', 0, 1, 'png')).toBe('画布.png');
    expect(fileNameFor('画布', 0, 1, 'jpg')).toBe('画布.jpg');
    // 一张都没有也按一张算，不出现序号
    expect(fileNameFor('画布', 0, 0, 'png')).toBe('画布.png');
  });

  it('扩展名照给的，不多不少', () => {
    const exts = ['png', 'jpg', 'webp', 'jpeg'];
    for (const ext of exts) {
      expect(fileNameFor('画布', 0, 1, ext)).toBe(`画布.${ext}`);
      expect(fileNameFor('画布', 0, 10, ext)).toBe(`画布-01.${ext}`);
      expect(fileNameFor('画布', 9, 10, ext)).toBe(`画布-10.${ext}`);
    }
  });

  it('10 张时补到两位，01~10', () => {
    const names = Array.from({ length: 10 }, (_unused, index) =>
      fileNameFor('画布', index, 10, 'png'),
    );
    expect(names).toEqual([
      '画布-01.png',
      '画布-02.png',
      '画布-03.png',
      '画布-04.png',
      '画布-05.png',
      '画布-06.png',
      '画布-07.png',
      '画布-08.png',
      '画布-09.png',
      '画布-10.png',
    ]);
  });

  it('100 张时补到三位，001~100', () => {
    const names = Array.from({ length: 100 }, (_unused, index) =>
      fileNameFor('画布', index, 100, 'png'),
    );
    expect(names).toHaveLength(100);
    expect(names[0]).toBe('画布-001.png');
    expect(names[1]).toBe('画布-002.png');
    expect(names[8]).toBe('画布-009.png');
    expect(names[9]).toBe('画布-010.png');
    expect(names[98]).toBe('画布-099.png');
    expect(names[99]).toBe('画布-100.png');
  });

  it('主干先过 safeStem', () => {
    expect(fileNameFor('a/b', 0, 10, 'png')).toBe('a-b-01.png');
    expect(fileNameFor('   ', 0, 1, 'png')).toBe('画布.png');
    // 主干里的「?」已换成「-」，接上序号就是「图--10」
    expect(fileNameFor('图?', 9, 10, 'webp')).toBe('图--10.webp');
    expect(fileNameFor('a'.repeat(61), 0, 1, 'png')).toBe(`${'a'.repeat(60)}.png`);
  });
});

describe('outputSize 导出尺寸', () => {
  it('裁剪框乘原图尺寸乘倍率', () => {
    expect(outputSize({ width: 1000, height: 500 }, FULL, 1)).toEqual({
      width: 1000,
      height: 500,
      clamped: false,
    });
    expect(
      outputSize({ width: 1000, height: 500 }, { x: 0.5, y: 0.2, width: 0.5, height: 1 }, 1),
    ).toEqual({ width: 500, height: 500, clamped: false });
    // 裁剪位置不影响尺寸，只有宽高比和倍率算数
    expect(
      outputSize({ width: 1000, height: 500 }, { x: 0.25, y: 0.5, width: 0.5, height: 0.4 }, 2),
    ).toEqual({ width: 1000, height: 400, clamped: false });
  });

  it('小数四舍五入', () => {
    // 11*0.5=5.5 → 6、13*0.5=6.5 → 7
    expect(
      outputSize({ width: 11, height: 13 }, { x: 0, y: 0, width: 0.5, height: 0.5 }, 1),
    ).toEqual({ width: 6, height: 7, clamped: false });
    // 11*0.4=4.4 → 4、13*0.3=3.9 → 4
    expect(
      outputSize({ width: 11, height: 13 }, { x: 0, y: 0, width: 0.4, height: 0.3 }, 1),
    ).toEqual({ width: 4, height: 4, clamped: false });
  });

  it('四舍五入到 0 也留 1 像素', () => {
    // 10*0.01=0.1 → 0 → 抬到 1
    expect(
      outputSize({ width: 10, height: 10 }, { x: 0, y: 0, width: 0.01, height: 0.01 }, 1),
    ).toEqual({ width: 1, height: 1, clamped: false });
    // 只矮不留 0：宽 2、高 0.2 → 1
    expect(outputSize({ width: 2, height: 2 }, { x: 0, y: 0, width: 1, height: 0.1 }, 1)).toEqual({
      width: 2,
      height: 1,
      clamped: false,
    });
  });

  it('最长边超 8192 就等比缩回上限，clamped 为 true', () => {
    expect(MAX_SIDE).toBe(8192);
    // 宽是最长边：12000 → 8192，高 6000 → 4096
    expect(outputSize({ width: 4000, height: 2000 }, FULL, 3)).toEqual({
      width: 8192,
      height: 4096,
      clamped: true,
    });
    // 高是最长边
    expect(outputSize({ width: 2000, height: 4000 }, FULL, 3)).toEqual({
      width: 4096,
      height: 8192,
      clamped: true,
    });
    // 8000*1*3=24000 → 8192，4000*0.5*3=6000 → 2048
    expect(
      outputSize({ width: 8000, height: 4000 }, { x: 0, y: 0, width: 1, height: 0.5 }, 3),
    ).toEqual({ width: 8192, height: 2048, clamped: true });
  });

  it('正好 8192 不算超，clamped 为 false；多 1 像素才算超', () => {
    expect(outputSize({ width: 8192, height: 4096 }, FULL, 1)).toEqual({
      width: 8192,
      height: 4096,
      clamped: false,
    });
    expect(outputSize({ width: 8193, height: 100 }, FULL, 1)).toEqual({
      width: 8192,
      height: 100,
      clamped: true,
    });
  });
});
