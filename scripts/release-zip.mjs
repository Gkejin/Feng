/**
 * 写风的更新包（zip）。只用 zip 规范里很小的一块，和 apps/shell/src/release-zip.ts 读的那块对得上：
 * 不分卷、不加密、不用 zip64；空文件存储，其余 deflate；文件名一律 UTF-8 并打上标记，资源管理器解压也认得中文名。
 * 用 Node 自带的 zlib 压缩和算 crc32，不另装压缩库。
 */
import { createReadStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;
const UTF8_FLAG = 0x0800;
const VERSION = 20;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

/** zip 里存的是本地时间，精确到 2 秒；1980 年以前的按 1980 年算。 */
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function localHeader(entry, stamp) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_SIGNATURE, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(entry.flags, 6);
  header.writeUInt16LE(entry.method, 8);
  header.writeUInt16LE(stamp.time, 10);
  header.writeUInt16LE(stamp.date, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.compressedSize, 18);
  header.writeUInt32LE(entry.size, 22);
  header.writeUInt16LE(entry.name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, entry.name]);
}

function centralHeader(entry, stamp) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_SIGNATURE, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(VERSION, 6);
  header.writeUInt16LE(entry.flags, 8);
  header.writeUInt16LE(entry.method, 10);
  header.writeUInt16LE(stamp.time, 12);
  header.writeUInt16LE(stamp.date, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.compressedSize, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.name.length, 28);
  // 30 起：扩展长度、备注长度、起始分卷、内部属性、外部属性都是 0。
  header.writeUInt32LE(entry.offset, 42);
  return Buffer.concat([header, entry.name]);
}

/**
 * 按给的顺序把 files（{ name: 包里的路径（/ 分隔）, path: 磁盘上的文件 }）写成 out；out 已存在就报错。
 * 每个文件流式读、流式压，整个文件不进内存；中途出错删掉写了一半的 out。
 */
export async function writeZip(out, files, { time = new Date(), level = 9 } = {}) {
  if (files.length >= MAX_U16)
    throw new Error(`文件太多（${files.length} 个），超过不用 zip64 能装的数`);
  const stamp = dosDateTime(time);
  const handle = await open(out, 'wx');
  const written = [];
  let offset = 0;
  const write = async (buffer) => {
    await handle.write(buffer, 0, buffer.length, offset);
    offset += buffer.length;
  };
  try {
    for (const file of files) {
      const name = Buffer.from(file.name, 'utf8');
      const info = await stat(file.path);
      if (!info.isFile()) throw new Error(`不是文件：${file.path}`);
      if (info.size >= MAX_U32) throw new Error(`文件超过 4 GB：${file.path}`);
      const entry = {
        name,
        flags: name.every((byte) => byte < 0x80) ? 0 : UTF8_FLAG,
        method: info.size === 0 ? 0 : 8,
        crc: 0,
        compressedSize: 0,
        size: 0,
        offset,
      };
      // 先空出文件头的位置，压完知道大小和 crc32 再回填。
      offset += 30 + name.length;
      if (entry.method === 8) {
        const tap = new Transform({
          transform(chunk, _encoding, callback) {
            entry.crc = crc32(chunk, entry.crc);
            entry.size += chunk.length;
            callback(null, chunk);
          },
        });
        await pipeline(
          createReadStream(file.path),
          tap,
          createDeflateRaw({ level }),
          async (chunks) => {
            for await (const chunk of chunks) {
              await write(chunk);
              entry.compressedSize += chunk.length;
            }
          },
        );
        if (entry.size !== info.size) throw new Error(`打包时文件变了：${file.path}`);
      }
      if (entry.compressedSize >= MAX_U32 || offset >= MAX_U32) throw new Error('更新包超过 4 GB');
      const header = localHeader(entry, stamp);
      await handle.write(header, 0, header.length, entry.offset);
      written.push(entry);
    }
    const directoryOffset = offset;
    for (const entry of written) await write(centralHeader(entry, stamp));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(EOCD_SIGNATURE, 0);
    end.writeUInt16LE(written.length, 8);
    end.writeUInt16LE(written.length, 10);
    end.writeUInt32LE(offset - directoryOffset, 12);
    end.writeUInt32LE(directoryOffset, 16);
    await write(end);
    if (offset >= MAX_U32) throw new Error('更新包超过 4 GB');
    await handle.close();
    return { out, entries: written.length, bytes: offset };
  } catch (error) {
    await handle.close();
    await rm(out, { force: true });
    throw error;
  }
}
