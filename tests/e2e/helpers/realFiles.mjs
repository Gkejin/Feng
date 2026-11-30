/* global URL */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 固定测试夹具；所有用例再复制到临时目录，绝不写用户的真实配置。 */
export const REAL_DISPATCH_CONFIG = fileURLToPath(
  new URL('./派活配置.fixture.json', import.meta.url),
);

export const GUARDED_REAL_FILES = [REAL_DISPATCH_CONFIG];

/** 每份文件的内容指纹；读不到记「读不到」，跑完读得到了也算变了。 */
export function fingerprintRealFiles(files = GUARDED_REAL_FILES) {
  return Object.fromEntries(
    files.map((file) => {
      try {
        return [file, createHash('sha256').update(readFileSync(file)).digest('hex')];
      } catch {
        return [file, '读不到'];
      }
    }),
  );
}

/** 跑前记的指纹里，哪些文件现在不一样了。 */
export function changedRealFiles(before) {
  const now = fingerprintRealFiles(Object.keys(before));
  return Object.keys(before).filter((file) => before[file] !== now[file]);
}

export function realFilesChangedMessage(files) {
  return `e2e 跑的这段时间这些真文件变了：${files.join('、')}。不是你自己在应用里改的，就是有用例没走临时副本：查 launchApp 的 env 和直接起 electron 的用例。`;
}
