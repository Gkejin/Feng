import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isOrphanElectron,
  killOrphanElectrons,
  misplacedRunData,
  misplacedRunDataMessage,
  orphanRoots,
  type ElectronProcess,
} from '../e2e/helpers/e2eHousekeeping.mjs';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function proc(pid: number, parentPid: number, fields: Partial<ElectronProcess>): ElectronProcess {
  return { pid, parentPid, name: 'electron.exe', path: '', commandLine: '', ...fields };
}

describe('端到端开跑前清上次没退的 Electron', () => {
  const tmp = 'C:\\Users\\某人\\AppData\\Local\\Temp';
  it('只认 风副本、feng-e2e-product-* 里的 electron / 风.exe，用户在用的风和别的进程不碰', () => {
    expect(
      isOrphanElectron(
        proc(1, 0, { path: tmp + '\\风副本\\t1\\node_modules\\electron\\dist\\electron.exe' }),
      ),
    ).toBe(true);
    expect(
      isOrphanElectron(
        proc(2, 0, {
          path: 'D:\\repo\\node_modules\\electron.exe',
          commandLine:
            '"electron.exe" ' + tmp + '\\feng-e2e-product-abc\\apps\\shell\\dist\\main.js',
        }),
      ),
    ).toBe(true);
    expect(
      isOrphanElectron(proc(3, 0, { name: '风.exe', path: 'D:\\Apps\\风\\程序\\风.exe' })),
    ).toBe(false);
    expect(
      isOrphanElectron(proc(4, 0, { name: 'node.exe', path: tmp + '\\风副本\\t1\\node.exe' })),
    ).toBe(false);
  });

  it('按进程树只结束最上层，回结束的进程和可用内存', () => {
    const list = [
      proc(10, 1, { path: tmp + '\\风副本\\a\\electron.exe' }),
      proc(11, 10, { path: tmp + '\\风副本\\a\\electron.exe' }),
      proc(20, 1, { name: '风.exe', path: 'D:\\Apps\\风\\程序\\风.exe' }),
    ];
    expect(orphanRoots(list).map((p) => p.pid)).toEqual([10]);
    const killed: number[] = [];
    const out = killOrphanElectrons({
      list: () => list,
      kill: (pid) => killed.push(pid),
      freemem: () => 3 * 1024 ** 3,
    });
    expect(killed).toEqual([10]);
    expect(out.freeBytes).toBe(3 * 1024 ** 3);
  });
});

describe('运行数据第一层只认四个文件夹', () => {
  it('多出来的报名字；私人词、空的临时、数据仓库的 .git 和 .gitignore 不算；目录不在回空', () => {
    const root = mkdtempSync(join(tmpdir(), 'feng-rundata-'));
    temps.push(root);
    for (const name of ['我的', '设置', '缓存', '运行', '临时']) mkdirSync(join(root, name));
    writeFileSync(join(root, '私人词.txt'), '');
    // 用户数据仓库的根在这一层：.git 和 .gitignore 属于它，不算放错。
    mkdirSync(join(root, '.git'));
    writeFileSync(join(root, '.gitignore'), '/缓存/\n');
    expect(misplacedRunData(root)).toEqual([]);
    mkdirSync(join(root, '调试'));
    writeFileSync(join(root, '临时', 'x'), '');
    expect(misplacedRunData(root).sort()).toEqual(['临时', '调试'].sort());
    expect(misplacedRunDataMessage(['调试'])).toContain('缓存/临时/<编号>/');
    expect(misplacedRunData(join(root, '没有这个'))).toEqual([]);
  });
});
