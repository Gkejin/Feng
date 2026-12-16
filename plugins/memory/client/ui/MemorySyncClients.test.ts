import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MemoryClientStatus } from '@feng/contracts';
import { MemorySyncClients, syncPlaceText } from './MemorySyncClients';

const clients: readonly MemoryClientStatus[] = [
  { id: 'claude', label: 'Claude Code', installed: true, selected: true, path: '/tmp/.claude' },
  { id: 'codex', label: 'Codex CLI', installed: false, selected: false, path: '/tmp/.codex' },
  {
    id: 'feng',
    label: '风',
    installed: true,
    selected: true,
    path: '/tmp/.feng',
    error: '技能目录不可写',
    hint: '检查目录权限后重试',
  },
];

describe('成员页记忆同步客户端状态', () => {
  it('已安装、没装、同步出错各有独立状态和修复提示', () => {
    const html = renderToStaticMarkup(
      createElement(MemorySyncClients, { clients, sync: null, error: '' }),
    );
    expect(html).toContain('记忆同步到的 AI 应用');
    expect(html).toContain('data-memory-client="claude" data-status="installed"');
    expect(html).not.toContain('已安装 · ');
    expect(html).toContain('data-memory-client="codex" data-status="missing"');
    expect(html).toContain('这台电脑上没装 Codex CLI，勾不了');
    // 风自带记忆，不列进来，也就没有「已安装 · 未勾选」这种打架的状态（走查 37）。
    expect(html).not.toContain('data-memory-client="feng"');
  });

  it('同步出错写原因和修法', () => {
    const html = renderToStaticMarkup(
      createElement(MemorySyncClients, {
        clients: [
          {
            id: 'antigravity',
            label: 'Antigravity',
            installed: true,
            selected: true,
            path: '/tmp/.gemini/config',
            error: '技能目录不可写',
            hint: '检查目录权限后重试',
          },
        ],
        sync: null,
        error: '',
      }),
    );
    expect(html).toContain('data-memory-client="antigravity" data-status="error"');
    expect(html).toContain('没能同步给它');
    expect(html).toContain('技能目录不可写');
    expect(html).toContain('检查目录权限后重试');
  });

  it('装了的有勾选框，勾没勾照设置；没装的勾选框不能点；不写程序内部的文件夹名', () => {
    const html = renderToStaticMarkup(
      createElement(MemorySyncClients, {
        clients,
        sync: null,
        error: '',
        onToggle: () => undefined,
      }),
    );
    const box = (id: string): string =>
      new RegExp(`<input[^>]*aria-labelledby="memory-sync-client-${id}"[^>]*>`, 'u').exec(
        html,
      )?.[0] ?? '';
    expect(box('claude')).toContain('checked=""');
    expect(box('claude')).not.toContain('disabled');
    expect(box('codex')).toContain('disabled=""');
    expect(box('codex')).not.toContain('checked');
    expect(html).toContain(syncPlaceText('Claude Code'));
    expect(html).not.toContain('同步到它的 .claude');
  });

  it('没接上写设置的口子时勾选框都不能点，不做假勾选', () => {
    const html = renderToStaticMarkup(
      createElement(MemorySyncClients, { clients, sync: null, error: '' }),
    );
    const boxes = html.match(/<input[^>]*>/gu) ?? [];
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expect(box).toContain('disabled=""');
  });
});
