/**
 * 不认 .asar 的文件读写。Electron 把 node:fs 改成能读进 app.asar 包里，更新程序复制、解压、校验程序文件夹时
 * 碰到 resources\app.asar 会当成包去解析，报「Invalid package」；在 Electron 里换成它自带的原样 fs（original-fs），
 * 在 Node 里（单测）就是 node:fs。
 */
import type * as NodeFs from 'node:fs';

// original-fs 只在 Electron 里有，只能运行时按名字取。
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const plainFs = require(
  process.versions.electron ? 'original-fs' : 'node:fs',
) as typeof NodeFs;
