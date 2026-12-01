import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HOST_PLUGIN_EVENT_CHANNEL,
  RENDERER_EVENT_OWNERS,
  RENDERER_EVENT_TYPES,
  isRendererEvent,
} from './renderer-events';

describe('转给主界面的插件事件', () => {
  it('按事件类型和归属插件双重放行，别的插件不能冒充任务清单', () => {
    expect(isRendererEvent('groups/timeline', 'groups')).toBe(true);
    expect(isRendererEvent('approvals/state', 'approvals')).toBe(true);
    expect(isRendererEvent('dispatch/state', 'dispatch')).toBe(true);
    expect(isRendererEvent('dispatch/notice', 'dispatch')).toBe(true);
    expect(isRendererEvent('task-board/state', 'task-board')).toBe(true);
    expect(isRendererEvent('task-board/state', 'sample-panel')).toBe(false);
    expect(isRendererEvent('worktrees/state', 'worktrees')).toBe(true);
    expect(isRendererEvent('worktrees/state', 'sample-panel')).toBe(false);
    expect(isRendererEvent('member-feng/state', 'member-feng')).toBe(true);
    expect(isRendererEvent('member-feng/state', 'sample-panel')).toBe(false);
    expect(isRendererEvent('member/update', 'member-registry')).toBe(false);
    expect(isRendererEvent('acp/traffic', 'acp-driver')).toBe(false);
    expect(isRendererEvent(undefined, 'task-board')).toBe(false);
  });

  it('预加载脚本自带的名单和通道名跟这里一致', () => {
    const preload = readFileSync(new URL('../preload.ts', import.meta.url), 'utf8');
    expect(preload).toContain(`'${HOST_PLUGIN_EVENT_CHANNEL}'`);
    const listed = /const RENDERER_EVENT_OWNERS[^=]*=\s*\{([^}]*)\}/.exec(preload)?.[1] ?? '';
    const owners: Record<string, string> = {};
    for (const match of listed.matchAll(/'([^']+)':\s*'([^']+)'/g)) {
      if (match[1] !== undefined && match[2] !== undefined) {
        owners[match[1]] = match[2];
      }
    }
    expect(owners).toEqual(RENDERER_EVENT_OWNERS);
    expect(Object.keys(owners)).toEqual([...RENDERER_EVENT_TYPES]);
  });

  it('插件界面订的事件都在放行名单里：漏登记主进程就不转，界面永远等不到', () => {
    const pluginsRoot = fileURLToPath(new URL('../../../plugins/', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist') continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs)$/.test(name) && !name.includes('.test.')) files.push(full);
      }
    };
    for (const plugin of readdirSync(pluginsRoot)) {
      const client = join(pluginsRoot, plugin, 'client');
      try {
        if (statSync(client).isDirectory()) walk(client);
      } catch {
        // 没有界面的插件跳过
      }
    }
    const subscribed = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(/events\.on\(\s*'([^']+)'/g)) {
        if (match[1] !== undefined) subscribed.add(match[1]);
      }
    }
    expect(subscribed.size).toBeGreaterThan(0);
    expect([...subscribed].filter((type) => RENDERER_EVENT_OWNERS[type] === undefined)).toEqual([]);
  });
});
