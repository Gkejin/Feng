import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MemoryClientStatus } from '@feng/contracts';
import { MemorySyncClients } from './MemorySyncClients';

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
    expect(html).toContain('这台电脑上没装这个 AI 应用');
    expect(html).toContain('data-memory-client="feng" data-status="error"');
    expect(html).toContain('没能同步给它');
    expect(html).toContain('技能目录不可写');
    expect(html).toContain('检查目录权限后重试');
  });
});
