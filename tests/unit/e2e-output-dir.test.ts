import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OUTPUT_DIR_MARKER,
  e2eOutputDir,
  isRunDir,
  outputDirFromLog,
  outputRootOf,
  staleOutputDirs,
  sweepStaleOutputDirs,
} from '../e2e/helpers/e2eOutputDir.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = Date.parse('2026-12-12T00:00:00.000Z');
const day = 24 * 60 * 60 * 1000;
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-output-dir-'));
  temps.push(dir);
  mkdirSync(outputRootOf(dir), { recursive: true });
  return dir;
}

function runDir(root: string, name: string, ageDays: number) {
  const path = join(outputRootOf(root), name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'error-context.md'), '现场');
  const when = new Date(now - ageDays * day);
  utimesSync(path, when, when);
  return path;
}

describe('端到端输出目录按轮分开', () => {
  it('年月日-时分秒-进程号，和配置同一格式；同秒不同进程不撞', async () => {
    const cfg = await import('../../config/playwright.config');
    const got = e2eOutputDir(root, 321, new Date(now));
    expect(got.replaceAll('\\', '/')).toMatch(/\.cache\/test-results\/\d{14}-321$/u);
    const configured = String((cfg.default as { outputDir: string }).outputDir).replaceAll(
      '\\',
      '/',
    );
    expect(configured).toMatch(/\.cache\/test-results\/\d{14}-\d+$/u);
    expect(e2eOutputDir(root, 322, new Date(now))).not.toBe(got);
  });

  it('只清 3 天前的轮次目录，三天内的和别处的都不碰', () => {
    const dir = sandbox();
    const old = runDir(dir, '20261201000000-111', 4);
    const edge = runDir(dir, '20261209000000-222', 3);
    const fresh = runDir(dir, '20261211235959-333', 0.01);
    const file = join(outputRootOf(dir), '20261201000000-444');
    writeFileSync(file, '文件不是轮次目录');
    const outside = join(dir, '.cache', '20261201000000-555');
    mkdirSync(outside, { recursive: true });
    const odd = join(outputRootOf(dir), '随便起的名字');
    mkdirSync(odd, { recursive: true });
    const nested = join(outputRootOf(dir), '20261201000000-666', '里面');
    mkdirSync(nested, { recursive: true });

    expect(isRunDir(dir, old)).toBe(true);
    expect(staleOutputDirs(dir, now)).toEqual(['20261201000000-111']);
    expect(sweepStaleOutputDirs(dir, now)).toEqual(['20261201000000-111']);
    expect(isRunDir(dir, outside)).toBe(false);
    expect(isRunDir(dir, file)).toBe(false);
    expect(isRunDir(dir, outputRootOf(dir))).toBe(false);
    expect(isRunDir(dir, nested)).toBe(false);
    expect(staleOutputDirs(dir, now)).toEqual([]);
    expect(existsSync(join(fresh, 'error-context.md'))).toBe(true);
    expect(existsSync(join(edge, 'error-context.md'))).toBe(true);
    expect(outside).toBeTruthy();
    expect(odd).toBeTruthy();
  });

  it('台账跑从 reporter 输出里拿到真实目录', () => {
    const line = OUTPUT_DIR_MARKER + ' D:/repo/.cache/test-results/20261211235959-321';
    expect(outputDirFromLog('一行\n' + line + '\n尾行')).toBe(
      'D:/repo/.cache/test-results/20261211235959-321',
    );
    expect(outputDirFromLog('没打过')).toBe('');
  });
});
