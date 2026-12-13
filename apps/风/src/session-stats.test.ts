// 会话统计单测：请求数按助手消息算、每次回复工具数分布、耗时求和、目录与多会话汇总。
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aggregate,
  formatJson,
  formatReport,
  statsForPaths,
  statsFromJsonl,
  type JsonReport,
  type SessionStats,
} from './session-stats.ts';

const dirs: string[] = [];
function tempDir(): string {
  // 全局收尾会检查 %TEMP%/pa- 前缀的残留，测试目录不用 pa- 开头。
  const dir = mkdtempSync(join(tmpdir(), 'feng-stats-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  dirs.length = 0;
});

function assistant(toolNames: string[], durationMs: number): Record<string, unknown> {
  return {
    role: 'assistant',
    content: toolNames.map((name, i) => ({ type: 'toolCall', id: `c${i}`, name, arguments: {} })),
    durationMs,
  };
}

describe('statsFromJsonl', () => {
  it('按助手消息数算请求，按每个回复里的 toolCall 块算工具数分布', () => {
    const text = [
      JSON.stringify({ role: 'system', content: '', timestamp: 0 }),
      JSON.stringify({ role: 'user', content: [{ type: 'text', text: 'hi' }] }),
      JSON.stringify(assistant(['read'], 1000)),
      JSON.stringify({ role: 'toolResult', toolCallId: 'c0', content: [], durationMs: 20 }),
      JSON.stringify(assistant(['read', 'bash'], 2000)),
      JSON.stringify({ role: 'toolResult', toolCallId: 'c0', content: [], durationMs: 30 }),
      JSON.stringify({ role: 'toolResult', toolCallId: 'c1', content: [], durationMs: 40 }),
      JSON.stringify(assistant([], 500)),
    ].join('\n');
    const s = statsFromJsonl(text);
    expect(s.requests).toBe(3);
    expect(s.userMessages).toBe(1);
    expect(s.toolResults).toBe(3);
    expect(s.toolCalls).toBe(3);
    expect(s.toolsPerReply).toEqual({ 0: 1, 1: 1, 2: 1 });
    expect(s.timing).toEqual({
      modelMs: 3500,
      modelSamples: 3,
      toolMs: 90,
      toolSamples: 3,
      totalMs: 3590,
    });
  });

  it('忽略非 toolCall 的内容块，容忍结尾被掐断的半行', () => {
    const good = [
      JSON.stringify({
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '...' },
          { type: 'text', text: 'ok' },
          { type: 'toolCall', id: 'c0', name: 'read', arguments: {} },
        ],
        durationMs: 10,
      }),
    ].join('\n');
    const s = statsFromJsonl(`${good}\n{"role":"assistant","content":[`);
    expect(s.requests).toBe(1);
    expect(s.toolCalls).toBe(1);
    expect(s.toolsPerReply).toEqual({ 1: 1 });
  });

  it('非法字段不计入耗时样本，空文件返回全 0', () => {
    const s = statsFromJsonl(
      [
        JSON.stringify({ role: 'assistant', content: [], durationMs: 'oops' }),
        JSON.stringify({ role: 'toolResult', content: [], durationMs: null }),
      ].join('\n'),
    );
    expect(s.requests).toBe(1);
    expect(s.timing).toEqual({
      modelMs: 0,
      modelSamples: 0,
      toolMs: 0,
      toolSamples: 0,
      totalMs: 0,
    });
    expect(statsFromJsonl('')).toMatchObject({ requests: 0, toolsPerReply: {} });
  });
});

describe('statsForPaths / aggregate', () => {
  it('目录传入时只读 *.jsonl，多个输入汇总相加', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'sessions'));
    const sessionDir = join(dir, 'sessions');
    writeFileSync(
      join(sessionDir, 'a.jsonl'),
      [JSON.stringify(assistant(['read'], 100)), JSON.stringify(assistant([], 200))].join('\n'),
    );
    writeFileSync(
      join(sessionDir, 'b.jsonl'),
      [JSON.stringify(assistant(['bash', 'read'], 300))].join('\n'),
    );
    writeFileSync(join(sessionDir, 'notes.txt'), 'ignored');

    const sessions = statsForPaths([sessionDir]);
    expect(sessions.map((s) => s.sessionId)).toEqual(['a', 'b']);
    const total = aggregate(sessions);
    expect(total.sessions).toBe(2);
    expect(total.requests).toBe(3);
    expect(total.toolCalls).toBe(3);
    expect(total.toolsPerReply).toEqual({ 0: 1, 1: 1, 2: 1 });
    expect(total.timing.totalMs).toBe(600);

    const explicit = statsForPaths([join(sessionDir, 'b.jsonl'), join(sessionDir, 'a.jsonl')]);
    expect(aggregate(explicit).requests).toBe(3);
    expect(() => statsForPaths([join(dir, 'missing')])).toThrow(/路径不存在/);
  });
});

describe('formatReport / formatJson', () => {
  it('报告每个会话一行、汇总一行，含 2+ 占比', () => {
    const fake = {
      sessionId: 's1',
      file: '/x/s1.jsonl',
      bytes: 10,
      mtimeMs: 0,
      requests: 4,
      userMessages: 2,
      toolResults: 3,
      toolCalls: 5,
      toolsPerReply: { 0: 1, 1: 2, 2: 1 },
      timing: { modelMs: 60000, modelSamples: 4, toolMs: 3000, toolSamples: 3, totalMs: 63000 },
    } satisfies SessionStats;
    const total = aggregate([fake]);
    const report = formatReport([fake], total);
    const rows = report.split('\n');
    expect(rows[0]).toContain('会话编号');
    expect(rows[1].split('\t').slice(0, 5)).toEqual(['s1', '4', '2', '3', '5']);
    expect(report).toContain('平均每会话请求: 4.0');
    expect(report).toContain('2+ 个: 1 (25.0%)');
    expect(report).toContain('模型 1.0 分钟');
    const json = JSON.parse(formatJson([fake], total)) as JsonReport;
    expect(json.total.requests).toBe(4);
    expect(json.sessions[0].sessionId).toBe('s1');
  });
});
