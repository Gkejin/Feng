import { createHash } from 'node:crypto';
import type { WriteStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { plainFs } from './plain-fs';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

/**
 * 读风自己打的更新包（scripts/release-zip.mjs 写的 zip）。只认 zip 规范里很小的一块：
 * 不分卷、不加密、不用 zip64、只有存储和 deflate 两种压缩法、文件名是 UTF-8。
 * 别的 zip 一律当坏包拒掉，不去兼容：更新包只从风自己的发布来，认得越少越不容易被坏包带偏。
 */
export interface ZipEntry {
  /** 包里的路径，用 / 分隔；以 / 结尾的是文件夹条目。 */
  readonly name: string;
  readonly method: 0 | 8;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localHeaderOffset: number;
}

export interface ExtractedFile {
  readonly sha256: string;
  readonly size: number;
}

export interface ZipReader {
  readonly entries: readonly ZipEntry[];
  /** 把一条解到 target（必须是还不存在的路径），边解边算 sha256；大小或 crc32 对不上就报错。 */
  extract(
    entry: ZipEntry,
    target: string,
    onBytes?: (bytes: number) => void,
  ): Promise<ExtractedFile>;
  close(): Promise<void>;
}

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ENCRYPTED_FLAG = 0x0001;
const UTF8_FLAG = 0x0800;
const UNIX_HOST = 3;
const UNIX_TYPE_MASK = 0o170000;
const UNIX_SYMLINK = 0o120000;
const ZIP64_U16 = 0xffff;
const ZIP64_U32 = 0xffffffff;

async function readAt(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw new ZipFormatError('更新包没读完就到头了');
    done += bytesRead;
  }
  return buffer;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** 非 ASCII 的名字必须带 UTF-8 标记：没标记的编码不明，不猜。 */
function decodeName(bytes: Buffer, flaggedUtf8: boolean): string {
  const ascii = bytes.every((byte) => byte < 0x80);
  if (!ascii && !flaggedUtf8) throw new ZipFormatError('更新包里有编码不明的文件名');
  try {
    return utf8.decode(bytes);
  } catch {
    throw new ZipFormatError('更新包里有读不出的文件名');
  }
}

function findEndOfCentralDirectory(tail: Buffer): number {
  for (let index = tail.length - EOCD_SIZE; index >= 0; index -= 1) {
    if (
      tail.readUInt32LE(index) === EOCD_SIGNATURE &&
      index + EOCD_SIZE + tail.readUInt16LE(index + 20) === tail.length
    ) {
      return index;
    }
  }
  throw new ZipFormatError('不是 zip 包：找不到目录结尾');
}

function parseCentralDirectory(
  directory: Buffer,
  count: number,
  directoryOffset: number,
): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let position = 0;
  for (let index = 0; index < count; index += 1) {
    if (
      position + CENTRAL_SIZE > directory.length ||
      directory.readUInt32LE(position) !== CENTRAL_SIGNATURE
    ) {
      throw new ZipFormatError('更新包的目录坏了');
    }
    const madeBy = directory.readUInt16LE(position + 4);
    const flags = directory.readUInt16LE(position + 8);
    const method = directory.readUInt16LE(position + 10);
    const crc = directory.readUInt32LE(position + 16);
    const compressedSize = directory.readUInt32LE(position + 20);
    const size = directory.readUInt32LE(position + 24);
    const nameLength = directory.readUInt16LE(position + 28);
    const extraLength = directory.readUInt16LE(position + 30);
    const commentLength = directory.readUInt16LE(position + 32);
    const diskStart = directory.readUInt16LE(position + 34);
    const externalAttributes = directory.readUInt32LE(position + 38);
    const localHeaderOffset = directory.readUInt32LE(position + 42);
    const next = position + CENTRAL_SIZE + nameLength + extraLength + commentLength;
    if (next > directory.length) throw new ZipFormatError('更新包的目录坏了');
    const name = decodeName(
      directory.subarray(position + CENTRAL_SIZE, position + CENTRAL_SIZE + nameLength),
      (flags & UTF8_FLAG) !== 0,
    );
    position = next;
    if ((flags & ENCRYPTED_FLAG) !== 0) throw new ZipFormatError(`更新包里有加密的文件：${name}`);
    if (method !== 0 && method !== 8) throw new ZipFormatError(`更新包用了不认识的压缩法：${name}`);
    if (compressedSize === ZIP64_U32 || size === ZIP64_U32 || localHeaderOffset === ZIP64_U32) {
      throw new ZipFormatError('不认 zip64 的更新包');
    }
    if (diskStart !== 0) throw new ZipFormatError('不认分卷的更新包');
    if (method === 0 && compressedSize !== size)
      throw new ZipFormatError(`更新包里的大小对不上：${name}`);
    if (
      madeBy >>> 8 === UNIX_HOST &&
      ((externalAttributes >>> 16) & UNIX_TYPE_MASK) === UNIX_SYMLINK
    ) {
      throw new ZipFormatError(`更新包里有链接：${name}`);
    }
    if (localHeaderOffset + LOCAL_SIZE + nameLength + compressedSize > directoryOffset) {
      throw new ZipFormatError(`更新包里的文件越过了目录：${name}`);
    }
    entries.push({ name, method, crc32: crc, compressedSize, size, localHeaderOffset });
  }
  if (position !== directory.length) throw new ZipFormatError('更新包的目录长度对不上');
  return entries;
}

export async function openZip(path: string): Promise<ZipReader> {
  const handle = await plainFs.promises.open(path, 'r');
  try {
    const { size } = await handle.stat();
    if (size < EOCD_SIZE) throw new ZipFormatError('不是 zip 包：文件太小');
    const tailLength = Math.min(size, EOCD_SIZE + MAX_COMMENT);
    const tail = await readAt(handle, tailLength, size - tailLength);
    const end = findEndOfCentralDirectory(tail);
    const disk = tail.readUInt16LE(end + 4);
    const directoryDisk = tail.readUInt16LE(end + 6);
    const countOnDisk = tail.readUInt16LE(end + 8);
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (disk !== 0 || directoryDisk !== 0 || countOnDisk !== count) {
      throw new ZipFormatError('不认分卷的更新包');
    }
    if (count === ZIP64_U16 || directorySize === ZIP64_U32 || directoryOffset === ZIP64_U32) {
      throw new ZipFormatError('不认 zip64 的更新包');
    }
    // 目录紧挨着结尾：中间夹了东西（zip64 定位块、拼接的数据）一律不认。
    if (directoryOffset + directorySize !== size - tailLength + end) {
      throw new ZipFormatError('更新包的目录位置不对');
    }
    const directory = await readAt(handle, directorySize, directoryOffset);
    const entries = parseCentralDirectory(directory, count, directoryOffset);
    return {
      entries,
      extract: (entry, target, onBytes) => extractEntry(handle, entry, target, onBytes),
      close: () => handle.close(),
    };
  } catch (error: unknown) {
    await handle.close();
    throw error;
  }
}

/**
 * 出错后把写了一半的文件删掉，盘上不留半成品；目标本来就有的（不是自己建的）一下都不碰。
 * 先销毁流、等句柄真正关掉再删，Windows 上句柄没放就删不掉。
 */
async function dropPartial(
  target: string,
  sink: WriteStream,
  created: Promise<boolean>,
): Promise<void> {
  if (!(await created)) return;
  if (!sink.destroyed) sink.destroy();
  if (!sink.closed) await new Promise<void>((resolve) => sink.once('close', () => resolve()));
  try {
    await plainFs.promises.unlink(target);
  } catch {
    // 已经没了，没什么可删的。
  }
}

async function extractEntry(
  handle: FileHandle,
  entry: ZipEntry,
  target: string,
  onBytes?: (bytes: number) => void,
): Promise<ExtractedFile> {
  const header = await readAt(handle, LOCAL_SIZE, entry.localHeaderOffset);
  if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new ZipFormatError(`更新包里的文件头坏了：${entry.name}`);
  }
  const dataStart =
    entry.localHeaderOffset + LOCAL_SIZE + header.readUInt16LE(26) + header.readUInt16LE(28);
  const hash = createHash('sha256');
  let crc = 0;
  let written = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      written += chunk.length;
      if (written > entry.size) {
        callback(new ZipFormatError(`更新包里的文件比写的大：${entry.name}`));
        return;
      }
      crc = crc32(chunk, crc);
      hash.update(chunk);
      onBytes?.(chunk.length);
      callback(null, chunk);
    },
  });
  // wx：目标已经有东西（哪怕是链接）就报错，不顺着写出去。
  const sink = plainFs.createWriteStream(target, { flags: 'wx' });
  // 开成功说明 target 是自己刚建出来的，出错才删得；开失败说明目标本来就有东西，删不得。
  let created = false;
  const opened = new Promise<boolean>((resolve) => {
    sink.once('open', () => {
      created = true;
      resolve(true);
    });
    // 开到一半就关了（比如 EEXIST）：没有自己建的文件，动不得。
    sink.once('close', () => resolve(created));
  });
  try {
    if (entry.compressedSize === 0) {
      if (entry.method !== 0 || entry.size !== 0) {
        throw new ZipFormatError(`更新包里的文件是空的：${entry.name}`);
      }
      tap.end();
      await pipeline(tap, sink);
    } else {
      const source = handle.createReadStream({
        start: dataStart,
        end: dataStart + entry.compressedSize - 1,
        autoClose: false,
      });
      if (entry.method === 8) await pipeline(source, createInflateRaw(), tap, sink);
      else await pipeline(source, tap, sink);
    }
    // 校验在写完之后：这时 target 已经写满了内容，对不上就得把它删掉，不然盘上留下一个装了坏数据的半成品。
    if (written !== entry.size || crc >>> 0 !== entry.crc32) {
      throw new ZipFormatError(`更新包里的文件解出来对不上：${entry.name}`);
    }
  } catch (error: unknown) {
    await dropPartial(target, sink, opened);
    throw error;
  }
  return { sha256: hash.digest('hex'), size: written };
}
