// 读图护栏：只把 png/jpeg/gif/webp 原样转 base64 交给模型；超过 5 MB 不读文件只回提示；
// 别的图片类型（比如 bmp）只回格式提示。另测日志里图片 base64 被替换成「省略 N 字符」。
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { redactImageDataForLog } from '../cli.ts';
import {
  createReadToolDefinition,
  MAX_IMAGE_BYTES,
  ReadDedupCache,
  type ReadOperations,
} from './read.ts';

/** 1x1 的 png，够 detectSupportedImageMimeType 认出 image/png。 */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AL+1gAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * 24 位、40 字节 DIB 头的最小 bmp，够 detectSupportedImageMimeType 认出 image/bmp：
 * 声明文件大小 58、像素数据偏移 54、planes 1、bpp 24。
 */
function makeBmp(): Buffer {
  const bmp = Buffer.alloc(58);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  return bmp;
}

const cwd = process.cwd();

/** 只取测试要断言的那几个字段，避开 TextContent | ImageContent 的联合类型收窄。 */
interface Block {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'feng-read-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('读图片', () => {
  it('小图返回图片块，带 image/png 和 base64 字节', async () => {
    const smallPath = join(dir, 'small.png');
    await writeFile(smallPath, PNG_1X1);
    const tool = createReadToolDefinition(cwd);
    const result = await tool.execute('call-image', { path: smallPath }, undefined, undefined);
    const blocks = result.content as Block[];

    const imageBlock = blocks.find((block) => block.type === 'image');
    expect(imageBlock).toBeDefined();
    expect(imageBlock?.mimeType).toBe('image/png');
    expect(imageBlock?.data).toBe(PNG_1X1.toString('base64'));
    // 先一块文字交代类型，再一块图片
    expect(blocks[0]?.type).toBe('text');
    expect(blocks[0]?.text).toContain('图片，类型是image/png');
    // 程序化调用方拿到的结构化结果：图片块加一句说明
    expect(result.structuredContent).toEqual({
      type: 'image',
      data: PNG_1X1.toString('base64'),
      mimeType: 'image/png',
      note: '图片，类型是image/png',
    });
  });

  it('bmp 只回格式提示，不发图片块', async () => {
    const bmpPath = join(dir, 'sample.bmp');
    await writeFile(bmpPath, makeBmp());
    const tool = createReadToolDefinition(cwd);
    const result = await tool.execute('call-image-bmp', { path: bmpPath }, undefined, undefined);
    const blocks = result.content as Block[];

    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('text');
    expect(blocks[0]?.text).toBe('这种图片格式（image/bmp）模型不收，先转成 png 或 jpg 再读');
    expect(blocks.some((block) => block.type === 'image')).toBe(false);
    expect(result.structuredContent).toBe(
      '这种图片格式（image/bmp）模型不收，先转成 png 或 jpg 再读',
    );
  });

  it('超过 5 MB 的图只回一句超限提示，不读文件内容', async () => {
    // 自定义 ops：只报告文件很大，一旦去读内容就让测试失败。
    const bigPath = join(dir, 'big.png');
    let readCalled = false;
    const operations: ReadOperations = {
      access: () => Promise.resolve(),
      detectImageMimeType: () => Promise.resolve('image/png'),
      statFile: () => Promise.resolve(MAX_IMAGE_BYTES + 1),
      readFile: () => {
        readCalled = true;
        return Promise.reject(new Error('超过 5 MB 的图不该读进内存'));
      },
    };
    const tool = createReadToolDefinition(cwd, { operations });
    const result = await tool.execute('call-image-big', { path: bigPath }, undefined, undefined);
    const blocks = result.content as Block[];

    expect(readCalled).toBe(false);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('text');
    expect(blocks[0]?.text).toContain('图片超过 5 MB，风不发给模型，先缩小再读');
    expect(blocks.some((block) => block.type === 'image')).toBe(false);
  });
});

describe('打日志时省略图片 base64', () => {
  it('image 块的 data 换成「省略 N 字符」，其它字段和原事件不变', () => {
    const imageData = 'iVBORw0KGgo'.repeat(100);
    const event = {
      type: 'tool_execution_end',
      result: {
        content: [
          { type: 'text', text: '图片，类型是image/png' },
          { type: 'image', data: imageData, mimeType: 'image/png' },
        ],
      },
    };

    const line = JSON.stringify(redactImageDataForLog(event));

    expect(line).not.toContain(imageData);
    expect(line).toContain(`省略 ${imageData.length} 字符`);
    expect(line).toContain('图片，类型是image/png');
    expect(line).toContain('image/png');
    // 入参不能被改：交给模型和存进会话的消息要用原文
    expect(event.result.content[1]?.data).toBe(imageData);
  });
});

describe('重复读同一段范围', () => {
  const textOf = (result: { content: unknown }): string => {
    const block = (result.content as Block[])[0];
    return block?.text ?? '';
  };

  it('文件没改过时第二次只回一句，改过就重读', async () => {
    const filePath = join(dir, 'dedupe.txt');
    await writeFile(filePath, 'line-one\nline-two\nline-three');
    const cache = new ReadDedupCache();
    const tool = createReadToolDefinition(cwd, { cache });

    const first = await tool.execute('dedupe-1', { path: filePath }, undefined, undefined);
    expect(textOf(first)).toContain('line-two');

    const second = await tool.execute('dedupe-2', { path: filePath }, undefined, undefined);
    expect(textOf(second)).toBe(
      `这份文件 ${filePath} 和第 1 步读到的完全一样（3 行），内容看第 1 步的结果，这里不再重复。`,
    );

    // 改了内容（字节数也变），必须重新给出全文。
    await writeFile(filePath, 'line-one\nchanged-line\nline-three\n');
    const third = await tool.execute('dedupe-3', { path: filePath }, undefined, undefined);
    expect(textOf(third)).toContain('changed-line');
    expect(textOf(third)).not.toContain('没改过');
  });

  it('部分读取仍按起止行去重，换范围就重新出内容', async () => {
    const filePath = join(dir, 'dedupe-range.txt');
    await writeFile(filePath, 'one\ntwo\nthree\nfour');
    const cache = new ReadDedupCache();
    const tool = createReadToolDefinition(cwd, { cache });

    await tool.execute('range-1', { path: filePath, offset: 2, limit: 2 }, undefined, undefined);
    const repeated = await tool.execute(
      'range-2',
      { path: filePath, offset: 2, limit: 2 },
      undefined,
      undefined,
    );
    expect(textOf(repeated)).toBe(
      `这份文件 ${filePath} 和第 1 步读到的完全一样（4 行），内容看第 1 步的结果，这里不再重复。`,
    );

    const otherRange = await tool.execute(
      'range-3',
      { path: filePath, offset: 3, limit: 1 },
      undefined,
      undefined,
    );
    expect(textOf(otherRange)).toContain('three');
    expect(textOf(otherRange)).toContain('Use offset=4 to continue.');
  });

  it('压缩后清空记录，再读重新出全文', async () => {
    const filePath = join(dir, 'dedupe-reset.txt');
    await writeFile(filePath, 'alpha\nbeta');
    const cache = new ReadDedupCache();
    const tool = createReadToolDefinition(cwd, { cache });

    await tool.execute('reset-1', { path: filePath }, undefined, undefined);
    const repeated = await tool.execute('reset-2', { path: filePath }, undefined, undefined);
    expect(textOf(repeated)).toBe(
      `这份文件 ${filePath} 和第 1 步读到的完全一样（2 行），内容看第 1 步的结果，这里不再重复。`,
    );

    cache.clear();
    const afterCompaction = await tool.execute('reset-3', { path: filePath }, undefined, undefined);
    expect(textOf(afterCompaction)).toContain('alpha');
    expect(textOf(afterCompaction)).not.toContain('没改过');
  });
});
