import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DISPATCH_NOTICE_KINDS, parseDispatchEvent } from '../../packages/contracts/src/index';

const DISPATCH_DIR = join(__dirname, '..', '..', 'plugins', 'dispatch');

/** 派活插件源码里所有 emitNotice('种类', …) 的种类。 */
function emittedKinds(): string[] {
  const kinds = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.m?js$/u.test(entry.name)) {
        const text = readFileSync(path, 'utf8');
        for (const match of text.matchAll(/emitNotice\(\s*'([a-z_]+)'/gu)) kinds.add(match[1]!);
      }
    }
  };
  walk(DISPATCH_DIR);
  return [...kinds].sort();
}

describe('派活通知种类对账', () => {
  it('插件发出的每一种通知，契约都认，不会在壳里被丢掉', () => {
    const known = new Set<string>(DISPATCH_NOTICE_KINDS);
    const kinds = emittedKinds();
    expect(kinds.length).toBeGreaterThan(10);
    expect(kinds.filter((kind) => !known.has(kind))).toEqual([]);
  });

  it('表里的种类都能过解析，表外的种类解析成 null', () => {
    for (const kind of DISPATCH_NOTICE_KINDS) {
      expect(
        parseDispatchEvent({
          type: 'dispatch/notice',
          pluginId: 'dispatch',
          kind,
          message: '一句话',
          at: 1,
        }),
      ).not.toBeNull();
    }
    expect(
      parseDispatchEvent({
        type: 'dispatch/notice',
        pluginId: 'dispatch',
        kind: 'made_up',
        message: '一句话',
        at: 1,
      }),
    ).toBeNull();
  });

  it('center_renew_skipped 的提示对用户说大白话，不带内部词', () => {
    const server = readFileSync(join(DISPATCH_DIR, 'server', 'index.mjs'), 'utf8');
    const at = server.indexOf("'center_renew_skipped'");
    expect(at).toBeGreaterThan(-1);
    const tail = server.slice(at, at + 300);
    expect(tail).not.toContain('回帧');
    expect(tail).not.toContain('续租');
    expect(tail).toContain('失联');
    expect(tail).toContain('派出去');
    expect(tail).toContain('按失联收回重排');
  });
});
