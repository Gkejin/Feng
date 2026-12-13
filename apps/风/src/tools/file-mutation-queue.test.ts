import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withFileMutationQueue } from './file-mutation-queue.ts';

function sameFileVariant(target: string): string {
  if (process.platform !== 'win32') return `${dirname(target)}//./${basename(target)}`;
  const toggledDrive = target.replace(/^([A-Za-z]):/, (_match, drive: string) =>
    drive === drive.toUpperCase() ? `${drive.toLowerCase()}:` : `${drive.toUpperCase()}:`,
  );
  return toggledDrive.replace(/\\/g, '/').replace(/\/[^/]*$/, (tail) => tail.toLowerCase());
}

describe('file mutation queue', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'feng-file-mutation-queue-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== 'win32')(
    '同一文件的大小写/盘符/斜杠变体串行，两份改动都留下',
    async () => {
      const target = join(tempDir, 'SharedCase.TXT');
      const variant = sameFileVariant(target);
      let active = 0;
      let peak = 0;

      const run = (path: string, marker: string) =>
        withFileMutationQueue(path, async () => {
          active += 1;
          peak = Math.max(peak, active);
          try {
            const previous = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return '';
              throw error;
            });
            await new Promise((resolve) => setTimeout(resolve, 40));
            await writeFile(path, `${previous}${marker}\n`, 'utf8');
          } finally {
            active -= 1;
          }
        });

      await Promise.all([run(target, 'first'), run(variant, 'second')]);

      expect(peak).toBe(1);
      const finalText = await readFile(target, 'utf8');
      expect(finalText).toContain('first');
      expect(finalText).toContain('second');
    },
  );

  it.skipIf(process.platform !== 'win32')(
    '文件与父目录都不存在时，变体路径仍按同一把归一键串行',
    async () => {
      const target = join(tempDir, 'MissingDir', 'NestedCase.TXT');
      const variant = sameFileVariant(target);
      let active = 0;
      let peak = 0;

      const run = (path: string, marker: string) =>
        withFileMutationQueue(path, async () => {
          active += 1;
          peak = Math.max(peak, active);
          try {
            const previous = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return '';
              throw error;
            });
            await new Promise((resolve) => setTimeout(resolve, 40));
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, `${previous}${marker}\n`, 'utf8');
          } finally {
            active -= 1;
          }
        });

      await Promise.all([run(target, 'first'), run(variant, 'second')]);

      expect(peak).toBe(1);
      const finalText = await readFile(target, 'utf8');
      expect(finalText).toContain('first');
      expect(finalText).toContain('second');
    },
  );

  it('不同文件仍可并发进入', async () => {
    let active = 0;
    let peak = 0;
    let entered = 0;
    let release!: () => void;
    const bothEntered = new Promise<void>((resolve) => {
      release = resolve;
    });
    const timeout = setTimeout(release, 1000);

    const run = (path: string) =>
      withFileMutationQueue(path, async () => {
        active += 1;
        peak = Math.max(peak, active);
        entered += 1;
        if (entered === 2) release();
        try {
          await bothEntered;
        } finally {
          active -= 1;
        }
      });

    try {
      await Promise.all([run(join(tempDir, 'a.txt')), run(join(tempDir, 'b.txt'))]);
    } finally {
      clearTimeout(timeout);
    }

    expect(peak).toBe(2);
  });
});
