// 额度统计单测：token 合计与命中率、工具结果字数、整篇读文件识别（直接调用与 run_code 内）、重复读汇总。
import { describe, expect, it } from 'vitest';
import {
  aggregateUsage,
  formatUsageReport,
  fullReadsInCode,
  normalizePath,
  taskCardPathFrom,
  usageFromJsonl,
  type SessionUsage,
} from './session-usage.ts';

function assistant(
  usage: Record<string, number>,
  calls: { id: string; name: string; arguments: Record<string, unknown> }[] = [],
): string {
  return JSON.stringify({
    role: 'assistant',
    content: calls.map((c) => ({ type: 'toolCall', ...c })),
    usage,
  });
}

function result(toolName: string, toolCallId: string, text: string, isError = false): string {
  return JSON.stringify({
    role: 'toolResult',
    toolName,
    toolCallId,
    content: [{ type: 'text', text }],
    isError,
  });
}

describe('usageFromJsonl: token 合计与命中率', () => {
  it('按助手消息累加 usage，命中率 = 读缓存 ÷ (输入 + 读缓存 + 写缓存)', () => {
    const text = [
      assistant({ input: 100, output: 10, cacheRead: 0, cacheWrite: 300 }),
      assistant({ input: 50, output: 20, cacheRead: 300, cacheWrite: 0 }),
      assistant({ input: 50, output: 5, cacheRead: 600, cacheWrite: 0 }),
    ].join('\n');
    const u = usageFromJsonl(text);
    expect(u.requests).toBe(3);
    expect(u.input).toBe(200);
    expect(u.cacheRead).toBe(900);
    expect(u.cacheWrite).toBe(300);
    expect(u.output).toBe(35);
    expect(u.hitRate).toBeCloseTo(900 / 1400, 10);
  });

  it('全部输入为 0 时命中率记 0，缺 usage 的消息按 0 算', () => {
    const u = usageFromJsonl(JSON.stringify({ role: 'assistant', content: [] }));
    expect(u.requests).toBe(1);
    expect(u.hitRate).toBe(0);
    expect(usageFromJsonl('').requests).toBe(0);
  });
});

describe('usageFromJsonl: 工具结果字数', () => {
  it('按 toolName 分组计字数和条数，未知工具记到 other，只算 text 块', () => {
    const text = [
      assistant({ input: 1 }),
      result('run_code', 'a', '你好ab'),
      result('bash', 'b', 'xyz'),
      JSON.stringify({
        role: 'toolResult',
        toolName: 'mystery',
        toolCallId: 'c',
        content: [
          { type: 'image', data: 'ignored' },
          { type: 'text', text: 'abcd' },
        ],
      }),
    ].join('\n');
    const u = usageFromJsonl(text);
    expect(u.toolChars).toEqual({ run_code: 4, bash: 3, other: 4 });
    expect(u.toolResults).toEqual({ run_code: 1, bash: 1, other: 1 });
  });
});

describe('fullReadsInCode: run_code 里的整篇读', () => {
  it('字面量路径且无 offset/limit 算整篇；带 offset 或 limit 不算', () => {
    const code = [
      'const a = await read({ path: "D:\\\\workspace\\\\a.md" });',
      'const b = await read({ path: "D:\\\\workspace\\\\b.md", offset: 3, limit: 5 });',
      'const c = await read({ path: "D:\\\\workspace\\\\c.md", limit: 5 });',
      "const d = await read({ path: 'D:\\\\workspace\\\\d.md' });",
    ].join('\n');
    const r = fullReadsInCode(code);
    expect(r.paths).toEqual(['D:\\workspace\\a.md', 'D:\\workspace\\d.md']);
    expect(r.unresolved).toBe(0);
  });

  it('路径是变量或拼接的记为无法还原，不猜路径', () => {
    const code = [
      'for (const f of files) { await read({ path: f }); }',
      'await read({ path: base + "\\\\x.md" });',
      'await read({ path: base, offset: 1, limit: 2 });',
    ].join('\n');
    const r = fullReadsInCode(code);
    expect(r.paths).toEqual([]);
    expect(r.unresolved).toBe(2);
  });

  it('顶层 const 字符串加 + 拼接的路径能还原，未知变量仍记为无法还原', () => {
    const code = [
      'const base = "D:\\\\workspace\\\\";',
      'const sub = base + "交接\\\\";',
      'await read({ path: base + "a.md" });',
      'await read({ path: sub + "b.md" });',
      'await read({ path: other + "c.md" });',
    ].join('\n');
    const r = fullReadsInCode(code);
    expect(r.paths).toEqual(['D:\\workspace\\a.md', 'D:\\workspace\\交接\\b.md']);
    expect(r.unresolved).toBe(1);
  });

  it('不把 myread( 这类名字误认为 read 调用', () => {
    const r = fullReadsInCode('await myread({ path: "x.md" });');
    expect(r.paths).toEqual([]);
  });
});

describe('usageFromJsonl: 整篇读文件', () => {
  it('直接 read 调用整篇读计入；分段读不计；报错的不计', () => {
    const text = [
      assistant({ input: 1 }, [
        { id: 'r1', name: 'read', arguments: { path: 'D:\\x\\a.md' } },
        { id: 'r2', name: 'read', arguments: { path: 'D:\\x\\b.md', offset: 1, limit: 9 } },
        { id: 'r3', name: 'read', arguments: { path: 'D:\\x\\c.md' } },
      ]),
      result('read', 'r1', 'ok'),
      result('read', 'r2', 'ok'),
      result('read', 'r3', 'ptc 模式下不能直接调用原生工具', true),
    ].join('\n');
    const u = usageFromJsonl(text);
    expect(u.fullReads).toEqual({ 'D:\\x\\a.md': 1 });
  });

  it('同一会话里同一文件的次数累加，路径大小写和斜杠不同也合并，显示先出现的写法', () => {
    const text = [
      assistant({ input: 1 }, [
        { id: 'r1', name: 'read', arguments: { path: 'D:/X/A.md' } },
        { id: 'r2', name: 'read', arguments: { path: 'd:\\x\\a.md' } },
      ]),
      result('read', 'r1', 'ok'),
      result('read', 'r2', 'ok'),
    ].join('\n');
    expect(usageFromJsonl(text).fullReads).toEqual({ 'D:\\X\\A.md': 2 });
    expect(normalizePath(' D:/X/A.md ')).toBe('D:\\X\\A.md');
  });
});

describe('taskCardPathFrom', () => {
  it('从首条用户消息里取任务卡路径，字符串或数组内容都认', () => {
    const str = JSON.stringify({
      role: 'user',
      content:
        '读任务卡 D:\\workspace\\feng\\数据\\我的\\交接\\回执-T1\\任务.md，按卡里写的要求做完。',
    });
    expect(taskCardPathFrom(str)).toBe('D:\\workspace\\feng\\数据\\我的\\交接\\回执-T1\\任务.md');
    const arr = JSON.stringify({
      role: 'user',
      content: [{ type: 'text', text: '读任务卡 E:\\卡\\任务.md，做完。' }],
    });
    expect(taskCardPathFrom(arr)).toBe('E:\\卡\\任务.md');
    expect(taskCardPathFrom(JSON.stringify({ role: 'user', content: '没有路径' }))).toBe('');
    expect(taskCardPathFrom('')).toBe('');
  });
});

describe('aggregateUsage 与报告', () => {
  function session(
    id: string,
    input: number,
    cacheRead: number,
    fullReads: Record<string, number>,
  ): SessionUsage {
    return {
      sessionId: id,
      requests: 2,
      input,
      cacheRead,
      cacheWrite: 0,
      output: 10,
      hitRate: cacheRead / (input + cacheRead),
      toolChars: { run_code: 100 },
      toolResults: { run_code: 2 },
      fullReads,
      unresolvedReads: 1,
      taskCardPath: '',
      taskCardTitle: '',
    };
  }

  it('跨会话按小写合并同一文件，会话数按不同会话算', () => {
    const t = aggregateUsage([
      session('s1', 1, 0, { 'D:\\X\\a.md': 1 }),
      session('s2', 1, 0, { 'd:\\x\\A.md': 2 }),
    ]);
    expect(t.repeatedReads).toEqual([{ path: 'D:\\X\\a.md', sessions: 2, reads: 3 }]);
  });

  it('合计、平均、命中率和重复读文件（按会话数降序）', () => {
    const sessions = [
      session('s1', 100, 300, { 'a.md': 2, 'b.md': 1 }),
      session('s2', 200, 0, { 'a.md': 1 }),
      session('s3', 300, 100, { 'a.md': 1, 'c.md': 5 }),
    ];
    const t = aggregateUsage(sessions);
    expect(t.sessions).toBe(3);
    expect(t.input).toBe(600);
    expect(t.cacheRead).toBe(400);
    expect(t.hitRate).toBeCloseTo(400 / 1000, 10);
    expect(t.avgInput).toBe(200);
    expect(t.avgRequests).toBe(2);
    expect(t.toolCharsSum).toBe(300);
    expect(t.unresolvedReads).toBe(3);
    expect(t.repeatedReads).toEqual([
      { path: 'a.md', sessions: 3, reads: 4 },
      { path: 'c.md', sessions: 1, reads: 5 },
      { path: 'b.md', sessions: 1, reads: 1 },
    ]);
  });

  it('报告含每个会话一行、工具表（缺的工具记 0）和重复读前 20', () => {
    const sessions = [session('s1', 100, 300, { 'a.md': 2 })];
    const report = formatUsageReport(sessions, aggregateUsage(sessions));
    expect(report).toContain('s1\t2\t100\t300\t75.0%');
    expect(report).toContain('read\t0\t0\t0.0%');
    expect(report).toContain('run_code\t2\t100\t100.0%');
    expect(report).toContain('a.md\t1\t2');
  });
});
