import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openZip, ZipFormatError } from '../../apps/shell/src/release-zip';
import { writeZip } from '../../scripts/release-zip.mjs';

const dirs: string[] = [];

function work(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pa-unit-zip-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

async function sampleZip(dir: string) {
  const src = join(dir, '源');
  mkdirSync(join(src, '启动器'), { recursive: true });
  const files = {
    '风.exe': randomBytes(300_000),
    '启动器/风.exe': Buffer.from('启动器'.repeat(1000)),
    '空.txt': Buffer.alloc(0),
    'resources/app.asar': Buffer.from('a'.repeat(50_000)),
  };
  mkdirSync(join(src, 'resources'), { recursive: true });
  for (const [name, data] of Object.entries(files))
    writeFileSync(join(src, ...name.split('/')), data);
  const out = join(dir, 'Feng.zip');
  await writeZip(
    out,
    Object.keys(files).map((name) => ({
      name: `程序/${name}`,
      path: join(src, ...name.split('/')),
    })),
    { time: new Date('2026-11-29T10:00:00Z') },
  );
  return { out, files };
}

describe('更新包 zip', () => {
  it('写出来再读回去：中文名、空文件、随机数据都原样，边解边算的校验值对得上', async () => {
    const dir = work();
    const { out, files } = await sampleZip(dir);
    const zip = await openZip(out);
    try {
      expect(zip.entries.map((entry) => entry.name)).toEqual(
        Object.keys(files).map((name) => `程序/${name}`),
      );
      const target = join(dir, '解');
      mkdirSync(target);
      for (const [index, entry] of zip.entries.entries()) {
        const file = join(target, `${index}.bin`);
        const data = Object.values(files)[index] ?? Buffer.alloc(0);
        const result = await zip.extract(entry, file);
        expect(result).toEqual({ sha256: sha(data), size: data.length });
        expect(readFileSync(file).equals(data)).toBe(true);
      }
    } finally {
      await zip.close();
    }
  });

  it('非 ASCII 的名字带 UTF-8 标记，资源管理器才不会解成乱码', async () => {
    const dir = work();
    const { out } = await sampleZip(dir);
    const bytes = readFileSync(out);
    expect(bytes.readUInt16LE(6) & 0x0800).toBe(0x0800);
  });

  it('解到已存在的路径就报错，不覆盖、不顺着链接写出去', async () => {
    const dir = work();
    const { out } = await sampleZip(dir);
    const zip = await openZip(out);
    try {
      const file = join(dir, '已有');
      writeFileSync(file, 'x');
      await expect(zip.extract(zip.entries[0]!, file)).rejects.toThrow();
      expect(readFileSync(file, 'utf8')).toBe('x');
    } finally {
      await zip.close();
    }
  });

  it('压缩数据被改了：解压或 crc32 对不上就报错', async () => {
    const dir = work();
    const { out } = await sampleZip(dir);
    const bytes = readFileSync(out);
    // 第一个文件（随机数据，几乎不可压缩）的数据区中间改一个字节。
    const nameLength = bytes.readUInt16LE(26);
    const at = 30 + nameLength + 1000;
    bytes.writeUInt8(bytes.readUInt8(at) ^ 0xff, at);
    writeFileSync(out, bytes);
    const zip = await openZip(out);
    try {
      await expect(zip.extract(zip.entries[0]!, join(dir, 'x'))).rejects.toThrow();
    } finally {
      await zip.close();
    }
  });

  it('crc32 对不上：报错，写了一半的文件删掉，盘上不留半成品', async () => {
    const dir = work();
    const { out } = await sampleZip(dir);
    const bytes = readFileSync(out);
    // 只把目录里记的 crc32 改坏：数据本身是好的，解出来大小对得上，单单校验值对不上。
    const directoryOffset = bytes.readUInt32LE(bytes.length - 22 + 16);
    bytes.writeUInt32LE(
      (bytes.readUInt32LE(directoryOffset + 16) ^ 0xff) >>> 0,
      directoryOffset + 16,
    );
    writeFileSync(out, bytes);
    const zip = await openZip(out);
    try {
      const target = join(dir, '半成品');
      await expect(zip.extract(zip.entries[0]!, target)).rejects.toBeInstanceOf(ZipFormatError);
      expect(existsSync(target)).toBe(false);
    } finally {
      await zip.close();
    }
  });

  it('不认的包一律拒掉：链接条目、没标 UTF-8 的中文名、加密、目录后面还夹着东西', async () => {
    const dir = work();
    const { out } = await sampleZip(dir);
    const original = readFileSync(out);
    const endOffset = original.length - 22;
    const directoryOffset = original.readUInt32LE(endOffset + 16);
    const patched = (change: (bytes: Buffer) => void) => {
      const bytes = Buffer.from(original);
      change(bytes);
      const file = join(dir, `${randomBytes(4).toString('hex')}.zip`);
      writeFileSync(file, bytes);
      return file;
    };
    const cases = [
      // Unix 宿主上的链接
      patched((bytes) => {
        bytes.writeUInt16LE((3 << 8) | 20, directoryOffset + 4);
        bytes.writeUInt32LE((0o120777 << 16) >>> 0, directoryOffset + 38);
      }),
      // 去掉 UTF-8 标记
      patched((bytes) => bytes.writeUInt16LE(0, directoryOffset + 8)),
      // 打上加密标记
      patched((bytes) => bytes.writeUInt16LE(0x0801, directoryOffset + 8)),
      // 不认识的压缩法
      patched((bytes) => bytes.writeUInt16LE(12, directoryOffset + 10)),
    ];
    for (const file of cases)
      await expect(openZip(file), file).rejects.toBeInstanceOf(ZipFormatError);
    // 目录和结尾之间夹了东西
    const gap = join(dir, 'gap.zip');
    const end = Buffer.from(original.subarray(endOffset));
    writeFileSync(gap, Buffer.concat([original.subarray(0, endOffset), Buffer.from('xx'), end]));
    await expect(openZip(gap)).rejects.toBeInstanceOf(ZipFormatError);
    const tiny = join(dir, 'tiny.zip');
    writeFileSync(tiny, 'PK');
    await expect(openZip(tiny)).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('写到一半出错：删掉写了一半的包', async () => {
    const dir = work();
    const out = join(dir, 'bad.zip');
    await expect(writeZip(out, [{ name: 'a', path: join(dir, '没有这个文件') }])).rejects.toThrow();
    expect(() => readFileSync(out)).toThrow();
  });
});
