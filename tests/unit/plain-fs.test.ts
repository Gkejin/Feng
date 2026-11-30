import * as nodeFs from 'node:fs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { plainFs } from '../../apps/shell/src/plain-fs';

const shellSrc = fileURLToPath(new URL('../../apps/shell/src/', import.meta.url));

describe('不认 .asar 的文件读写', () => {
  it('不在 Electron 里就是 node:fs', () => {
    expect(plainFs.promises.rename).toBe(nodeFs.promises.rename);
  });

  // 2026-11-30：更新程序用 node:fs 复制程序文件夹，Electron 把 resources\app.asar 当包解析，装新版报 Invalid package；单测跑在 Node 里拦不住。
  it.each(['portable-update.ts', 'release-zip.ts'])('%s 只经 plain-fs 读写文件', (file) => {
    const source = readFileSync(shellSrc + file, 'utf8');
    expect(source).not.toMatch(/import\s+\{[^}]*\}\s+from\s+'node:fs(?:\/promises)?'/u);
    expect(source).toContain("from './plain-fs'");
  });
});
