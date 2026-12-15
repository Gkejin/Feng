import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SLOT_PARTS,
  claimSlotDir,
  fixedFixture,
  resetSlot,
  slotDir,
  slotOfDataDir,
  slotRoot,
} from '../e2e/helpers/e2eSlots.mjs';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function base(): string {
  const dir = mkdtempSync(join(tmpdir(), 'slot-test-'));
  made.push(dir);
  return dir;
}

describe('端到端固定格', () => {
  it('同一工位同一次起应用总落在同一格，工位号写坏按 0', () => {
    const root = base();
    expect(slotDir('2', 1, root)).toBe(join(slotRoot(root), 'w2-1'));
    expect(slotDir(2, 1, root)).toBe(slotDir('2', 1, root));
    expect(slotDir('坏', 3, root)).toBe(join(slotRoot(root), 'w0-3'));
    expect(slotDir('', 0, root)).toBe(join(slotRoot(root), 'w0-1'));
  });

  it('只认格里的 data 是格的数据文件夹，别处的数据文件夹不算', () => {
    const root = base();
    const slot = slotDir(0, 1, root);
    expect(slotOfDataDir(join(slot, SLOT_PARTS.data), root)).toBe(slot);
    expect(slotOfDataDir(join(slot, 'other'), root)).toBeNull();
    expect(slotOfDataDir(join(root, 'w0-1', 'data'), root)).toBeNull();
    expect(slotOfDataDir(undefined, root)).toBeNull();
  });

  it('再用一格前清空上次留下的东西，各部分目录重新建好', () => {
    const root = base();
    const slot = slotDir(0, 1, root);
    resetSlot(slot);
    writeFileSync(join(slot, SLOT_PARTS.data, '上次留下.txt'), 'x');
    resetSlot(slot);
    expect(existsSync(join(slot, SLOT_PARTS.data, '上次留下.txt'))).toBe(false);
    expect(readdirSync(slot).sort()).toEqual(Object.values(SLOT_PARTS).sort());
  });

  it('固定测试数据同内容直接复用，内容改了或被动过才重建', () => {
    const root = base();
    const dir = fixedFixture('notes', { 'a.md': '一', 'b.md': '二' }, root);
    const built = statSync(join(dir, 'a.md')).mtimeMs;
    expect(fixedFixture('notes', { 'a.md': '一', 'b.md': '二' }, root)).toBe(dir);
    expect(statSync(join(dir, 'a.md')).mtimeMs).toBe(built);
    // 测试改了数据：整份重建，旧文件不留。
    fixedFixture('notes', { 'a.md': '改了' }, root);
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('改了');
    expect(existsSync(join(dir, 'b.md'))).toBe(false);
    // 上次被用例写脏了：对不上就重建。
    writeFileSync(join(dir, '多出来.md'), 'x');
    fixedFixture('notes', { 'a.md': '改了' }, root);
    expect(existsSync(join(dir, '多出来.md'))).toBe(false);
  });
  it('几个会话同时跑：别的活进程占着的格不碰，换备用格；占着的进程退了才收回来用', () => {
    const root = base();
    const alive = new Set([100, 200]);
    const isAlive = (pid: number) => alive.has(pid);
    const mine = claimSlotDir(0, 1, { pid: 100, isAlive, root });
    expect(mine).toBe(slotDir(0, 1, root));
    // 同一个工位进程下一条用例再认：还是这一格。
    expect(claimSlotDir(0, 1, { pid: 100, isAlive, root })).toBe(mine);
    // 另一个会话的工位 0 也来认：主格被 100 占着，拿备用格。
    const other = claimSlotDir(0, 1, { pid: 200, isAlive, root });
    expect(other).toBe(`${mine}~2`);
    // 100 退了：主格让给后来的。
    alive.delete(100);
    expect(claimSlotDir(0, 1, { pid: 300, isAlive, root })).toBe(mine);
    // 备用格全被活进程占着就报错，不去清别人的格。
    const all = new Set<number>();
    for (let pid = 1000; pid < 1100; pid += 1) all.add(pid);
    let next = 1000;
    const busy = (pid: number) => all.has(pid);
    expect(() => {
      for (;;) claimSlotDir(1, 1, { pid: next++, isAlive: busy, root });
    }).toThrow('都被别的进程占着');
  });
});
