import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseScheduleEvent, SCHEDULE_NOTICE_KINDS } from '../../packages/contracts/src/index';

const SCHEDULE_DIR = join(__dirname, '..', '..', 'plugins', 'schedule');

/** 定时任务插件源码里所有 emitNotice('种类', …) 的种类。 */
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
  walk(SCHEDULE_DIR);
  return [...kinds].sort();
}

describe('定时任务通知种类对账', () => {
  it('插件发出的每一种通知，契约都认，不会在壳里被丢掉', () => {
    const known = new Set<string>(SCHEDULE_NOTICE_KINDS);
    const kinds = emittedKinds();
    expect(kinds.length).toBeGreaterThan(2);
    expect(kinds.filter((kind) => !known.has(kind))).toEqual([]);
  });

  it('表里的种类都能过解析，表外的种类解析成 null', () => {
    for (const kind of SCHEDULE_NOTICE_KINDS) {
      expect(
        parseScheduleEvent({
          type: 'schedule/notice',
          pluginId: 'schedule',
          kind,
          message: '一句话',
          at: 1,
        }),
      ).not.toBeNull();
    }
    expect(
      parseScheduleEvent({
        type: 'schedule/notice',
        pluginId: 'schedule',
        kind: 'made_up',
        message: '一句话',
        at: 1,
      }),
    ).toBeNull();
  });
});
