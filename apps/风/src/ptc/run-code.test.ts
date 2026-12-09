// run_code 的桥、上限、截断、时限：子调用走原生工具实现，事件记录齐全，出错带回已完成结果。
import { Type } from 'typebox';
import { describe, expect, it, vi } from 'vitest';
import type { AnyAgentTool } from '@feng/agent-core';
import { createFakeRuntime } from './fake-runtime.ts';
import {
  createRunCodeToolDefinition,
  renderInspected,
  SHELL_TIMEOUT_GRACE_MS,
  subcallTimeoutMs,
  transpileTypeScript,
  truncateToBytes,
} from './run-code.ts';
import type { ToolDefinition } from '../tools/types.ts';
import {
  MAX_TIMEOUT_MS,
  type PtcAlert,
  type PtcRuntime,
  type PtcSubcallEvent,
  type PtcWatchMode,
} from './types.ts';

function fakeTool(name: string, execute: AnyAgentTool['execute']): AnyAgentTool {
  return {
    name,
    label: name,
    description: `${name} 测试工具`,
    parameters: Type.Object({ value: Type.String() }),
    execute,
  };
}

function toolResult(text: string) {
  return { content: [{ type: 'text' as const, text }], details: { ok: true } };
}

function makeTool(options: {
  code: string;
  tools?: Record<string, AnyAgentTool>;
  onSubcall?: (event: PtcSubcallEvent) => void;
  totalTimeoutMs?: number;
  perCallTimeoutMs?: number;
  maxReturnBytes?: number;
  runtime?: PtcRuntime;
  toolDefinitions?: ToolDefinition[];
  watchMode?: PtcWatchMode;
  onAlert?: (alert: PtcAlert) => void;
}) {
  const tools = options.tools ?? {
    first: fakeTool('first', (_id, args) =>
      Promise.resolve(toolResult(`first:${String((args as { value?: string }).value ?? '')}`)),
    ),
    second: fakeTool('second', (_id, args) =>
      Promise.resolve(toolResult(`second:${String((args as { value?: string }).value ?? '')}`)),
    ),
  };
  const definition = createRunCodeToolDefinition({
    runtime: options.runtime ?? createFakeRuntime(),
    tools,
    toolDefinitions: options.toolDefinitions ?? [],
    cwd: process.cwd(),
    onSubcall: options.onSubcall,
    totalTimeoutMs: options.totalTimeoutMs,
    perCallTimeoutMs: options.perCallTimeoutMs,
    maxReturnBytes: options.maxReturnBytes,
    watchMode: options.watchMode,
    onAlert: options.onAlert,
  });
  return {
    definition,
    run: () =>
      definition.execute(
        'tc-main',
        { code: options.code, description: '测试' },
        undefined,
        undefined,
        { cwd: process.cwd() },
      ),
  };
}

describe('TypeScript 转换与字节截断', () => {
  it('去掉类型标注，保留运行时代码', () => {
    expect(transpileTypeScript('const n: number = 1; inspect(n);').replace(/\s+/g, ' ')).toBe(
      'const n = 1; inspect(n);',
    );
    expect(transpileTypeScript('const n: number = 1;')).not.toContain('number');
  });

  it('超限时按 UTF-8 截断并注明', () => {
    const text = '中'.repeat(100);
    const cut = truncateToBytes(text, 64);
    expect(cut.truncated).toBe(true);
    expect(Buffer.byteLength(cut.text, 'utf8')).toBeLessThanOrEqual(64);
    expect(cut.text).toContain('已截断');
    expect(truncateToBytes('ok', 64).truncated).toBe(false);
  });
});

function textOf(result: Awaited<ReturnType<ReturnType<typeof makeTool>['run']>>): string {
  return result.content[0]?.type === 'text' ? result.content[0].text : '';
}

const syntaxErrorProgram = ['const first = 1;', 'const broken = [1, 2,)', 'inspect(first);'].join(
  '\n',
);

describe('run_code 解析失败提示', () => {
  it('说明是程序语法错，并给出行列、原文和常见写法', async () => {
    const { run } = makeTool({ code: syntaxErrorProgram });

    const text = textOf(await run());

    expect(text).toContain('这是你写的程序本身语法错');
    expect(text).toMatch(/第 2 行第 \d+ 列/);
    expect(text).toContain('出错原文：const broken = [1, 2,)');
    expect(text).toContain('反引号');
    expect(text).toContain('按行放进数组再 join');
  });

  it('同一个解析错误连续第二次出现时额外提醒换写法', async () => {
    const { run } = makeTool({ code: syntaxErrorProgram });

    const first = textOf(await run());
    const second = textOf(await run());

    expect(first).not.toContain('换写法');
    expect(second).toContain('换写法');
  });

  it('bash({ command: `…` }) 少写右花括号时直接指出，长行只截出错处前后一段', async () => {
    // 2026-11-29 盘会话实测最多的一种：命令写成一长串，结尾漏了 }。
    const longCommand = `cd "D:/repo" && ${'grep -n "x" a.ts && '.repeat(30)}echo done`;
    const code = [
      'const b = 1;',
      `const r = await bash({command:\`${longCommand}\`);`,
      'inspect(r);',
    ].join('\n');
    const { run } = makeTool({ code });

    const text = textOf(await run());

    expect(text).toContain('少写了右花括号');
    expect(text).not.toContain('按行放进数组再 join');
    const excerpt = /出错原文：(.*)/.exec(text)?.[1] ?? '';
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt).toContain('echo done`▶)');
    expect(excerpt.length).toBeLessThan(140);
  });
});

describe('run_code 桥与返回边界', () => {
  it('一次程序调多个工具，只有 inspect 的值交回对话，每个子调用都记事件', async () => {
    const events: PtcSubcallEvent[] = [];
    const { run } = makeTool({
      code: [
        'const a = await first({ value: "甲" });',
        'const b = await second({ value: "乙" });',
        'inspect(a.text, b.text);',
      ].join('\n'),
      onSubcall: (event) => events.push(event),
    });
    const result = await run();

    expect(result.isError).toBeFalsy();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('first:甲');
    expect(text).toContain('second:乙');
    expect(text).toContain('交回结果');
    // 没有 inspect 的中间值（比如 details）不出现在对话里。
    expect(text).not.toContain('"details"');
    expect(result.details.subcallEvents).toHaveLength(2);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.tool)).toEqual(['first', 'second']);
    expect(events[0]).toMatchObject({
      type: 'ptc_subcall',
      parentToolCallId: 'tc-main',
      index: 1,
      argsSummary: { value: 'string:3B' },
    });
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(events[0].resultBytes).toBeGreaterThan(0);
    expect(events[0].paths).toBeUndefined();
  });

  it('工具参数值不写进事件，文件工具只记路径', async () => {
    const events: PtcSubcallEvent[] = [];
    const reader = fakeTool('read', () => Promise.resolve(toolResult('内容')));
    const { run } = makeTool({
      code: 'const r = await read({ path: "src/关键.txt", token: "秘密" }); inspect(r.text);',
      tools: { read: reader },
      onSubcall: (event) => events.push(event),
    });
    await run();
    expect(JSON.stringify(events)).not.toContain('秘密');
    expect(events[0].argsSummary.token).toBe('string:6B');
    expect(events[0].paths).toEqual(['src/关键.txt']);
  });

  it('Promise.all 并发调多个工具', async () => {
    const { run } = makeTool({
      code: 'const [a, b] = await Promise.all([first({ value: "A" }), second({ value: "B" })]); inspect(a.text, b.text);',
    });
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('first:A');
    expect(text).toContain('second:B');
  });

  it('超长交回结果被截断，details 标出截断', async () => {
    const events: PtcSubcallEvent[] = [];
    const big = fakeTool('big', () => Promise.resolve(toolResult('长'.repeat(1000))));
    const bigRun = makeTool({
      code: 'const r = await big({ value: "x" }); inspect(r.text);',
      tools: { big },
      maxReturnBytes: 128,
      onSubcall: (event) => events.push(event),
    });
    const result = await bigRun.run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.details.truncated).toBe(true);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(128);
    expect(text).toContain('已截断');
    expect(events[0].resultBytes).toBeGreaterThan(0);
  });

  it('程序报错时错误与已完成的子调用一起交回', async () => {
    const { run } = makeTool({
      code: [
        'const a = await first({ value: "成功" });',
        'throw new Error("后面炸了")',
        'inspect(a.text);',
      ].join('\n'),
    });
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.isError).toBe(true);
    expect(text).toContain('后面炸了');
    expect(text).toContain('已完成的子调用');
    expect(text).toContain('first:成功');
  });

  it('单个子调用超时：掐断工具，记失败事件，已完成的子调用仍交回', async () => {
    const events: PtcSubcallEvent[] = [];
    const slow = fakeTool('slow', async (_id, _args, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (signal?.aborted) throw new Error('已中断');
      return toolResult('不该到这里');
    });
    const { run } = makeTool({
      code: [
        'const a = await first({ value: "先完成" });',
        'const b = await slow({ value: "慢慢来" });',
        'inspect(a.text, b.text);',
      ].join('\n'),
      tools: {
        first: fakeTool('first', () => Promise.resolve(toolResult('先完成'))),
        slow,
      },
      perCallTimeoutMs: 15,
      onSubcall: (event) => events.push(event),
    });
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.isError).toBe(true);
    expect(text).toContain('子调用 slow 超过');
    expect(text).toContain('已完成的子调用');
    expect(events.map((event) => [event.tool, event.ok])).toEqual([
      ['first', true],
      ['slow', false],
    ]);
  });

  it('死循环被总时限打断，不用等它自己结束', async () => {
    const { run } = makeTool({ code: 'while (true) {}', totalTimeoutMs: 20 });
    const started = Date.now();
    const result = await run();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('总时限');
  });

  it('没有运行时绑定时，程序里的工具调用报错而不碰文件', async () => {
    const { run } = makeTool({
      code: 'const r = await unknownTool({ value: "x" }); inspect(r);',
    });
    const result = await run();
    expect(result.isError).toBe(true);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toContain('没有绑定工具');
  });
});

describe('子调用确实进原生实现', () => {
  it('prepareArguments 与 execute 都被调用，参数原样交给工具实现', async () => {
    const prepare = vi.fn((args: unknown) => args);
    const execute = vi.fn(() => Promise.resolve(toolResult('ok')));
    const tool: AnyAgentTool = {
      name: 'native',
      label: 'native',
      description: '原生工具',
      parameters: Type.Object({ value: Type.String() }),
      prepareArguments: prepare,
      execute,
    };
    const { run } = makeTool({
      code: 'const r = await native({ value: "原样" }); inspect(r.text);',
      tools: { native: tool },
    });
    await run();
    expect(prepare).toHaveBeenCalledWith({ value: '原样' });
    expect(execute).toHaveBeenCalledWith(
      'tc-main:sub:1',
      { value: '原样' },
      expect.any(AbortSignal),
      undefined,
    );
  });
});

/** 参数里带 timeout（秒）的假 shell 工具，和 bash、powershell 一样。 */
function fakeShell(execute: AnyAgentTool['execute']): AnyAgentTool {
  return {
    name: 'shell',
    label: 'shell',
    description: 'shell 测试工具',
    parameters: Type.Object({ value: Type.String(), timeout: Type.Optional(Type.Number()) }),
    execute,
  };
}

describe('子调用时限跟着工具自己的 timeout 走', () => {
  const shell = fakeShell(() => Promise.resolve(toolResult('')));
  const plain = fakeTool('plain', () => Promise.resolve(toolResult('')));
  const asDefinition = (tool: AnyAgentTool) => tool as unknown as ToolDefinition;

  it('没有 timeout 参数的工具用统一时限', () => {
    expect(subcallTimeoutMs(asDefinition(plain), {}, 30_000, 600_000)).toBe(30_000);
    expect(subcallTimeoutMs(undefined, { timeout: 999 }, 30_000, 600_000)).toBe(30_000);
  });

  it('带 timeout 的工具：没传按默认 120 秒，传了按它的，都多等一会儿', () => {
    expect(subcallTimeoutMs(asDefinition(shell), {}, 30_000, 600_000)).toBe(
      120_000 + SHELL_TIMEOUT_GRACE_MS,
    );
    expect(subcallTimeoutMs(asDefinition(shell), { timeout: 300 }, 30_000, 600_000)).toBe(
      300_000 + SHELL_TIMEOUT_GRACE_MS,
    );
    // 传了不合法的值按默认算；比统一时限还短的照统一时限。
    expect(subcallTimeoutMs(asDefinition(shell), { timeout: -1 }, 30_000, 600_000)).toBe(
      120_000 + SHELL_TIMEOUT_GRACE_MS,
    );
    expect(subcallTimeoutMs(asDefinition(shell), { timeout: 1 }, 30_000, 600_000)).toBe(30_000);
  });

  it('命令一次最多等 30 分钟：要 20 分钟就真等 20 分钟，不会被 580 秒掐断', () => {
    expect(MAX_TIMEOUT_MS).toBe(30 * 60 * 1000);
    expect(subcallTimeoutMs(asDefinition(shell), { timeout: 1200 }, 30_000, MAX_TIMEOUT_MS)).toBe(
      1_200_000 + SHELL_TIMEOUT_GRACE_MS,
    );
    // 比 10 分钟的程序默认时限长得多，照样往下等。
    expect(
      subcallTimeoutMs(asDefinition(shell), { timeout: 1200 }, 30_000, MAX_TIMEOUT_MS),
    ).toBeGreaterThan(580_000);
    // 超大的 timeout 封顶在 30 分钟，定时器不会溢出。
    expect(
      subcallTimeoutMs(asDefinition(shell), { timeout: 3_000_000 }, 30_000, MAX_TIMEOUT_MS),
    ).toBe(MAX_TIMEOUT_MS);
  });

  it('命令要等更久时整段程序的时限跟着延，不被默认的 10 分钟（约 580 秒处）掐断', async () => {
    // 命令跑 400 毫秒，程序总时限只给 150 毫秒：靠命令自己的 timeout 把程序时限延上去。
    const slowShell = fakeShell(
      () => new Promise((resolve) => setTimeout(() => resolve(toolResult('跑完了')), 400)),
    );
    const { run } = makeTool({
      code: [
        'const r = await shell({ value: "npx pnpm verify:e2e", timeout: 1 });',
        'inspect(r.text);',
      ].join('\n'),
      tools: { shell: slowShell },
      toolDefinitions: [asDefinition(slowShell)],
      totalTimeoutMs: 150,
    });
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.isError).toBeFalsy();
    expect(text).toContain('跑完了');
  });

  it('没显式 timeout 的命令仍受整段程序总时限约束，不会顺带延长', async () => {
    const slowShell = fakeShell(
      () => new Promise((resolve) => setTimeout(() => resolve(toolResult('不该跑完')), 100)),
    );
    const { run } = makeTool({
      code: 'const r = await shell({ value: "npm test" }); inspect(r.text);',
      tools: { shell: slowShell },
      toolDefinitions: [asDefinition(slowShell)],
      totalTimeoutMs: 20,
    });
    const started = Date.now();
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';

    expect(result.isError).toBe(true);
    expect(text).toMatch(/总时限|子调用 shell 超过/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('跑得比统一时限久的 shell 子调用不再被掐断', async () => {
    const slowShell = fakeShell(
      () => new Promise((resolve) => setTimeout(() => resolve(toolResult('测完了')), 40)),
    );
    const { run } = makeTool({
      code: ['const r = await shell({ value: "npm test" });', 'inspect(r.text);'].join('\n'),
      tools: { shell: slowShell },
      toolDefinitions: [asDefinition(slowShell)],
      perCallTimeoutMs: 10,
    });
    const result = await run();
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(result.isError).toBeFalsy();
    expect(text).toContain('测完了');
  });
});

describe('交回结果的写法', () => {
  it('字符串原样写，换行、引号、反斜杠都不转义', () => {
    expect(renderInspected(['第一行\n第二行 "引号" D:\\workspace'])).toBe(
      '第一行\n第二行 "引号" D:\\workspace',
    );
  });

  it('多个值逐个标号，非字符串写 JSON', () => {
    expect(renderInspected(['甲', { n: 1 }, [2, 3]])).toBe(
      '[1]\n甲\n\n[2]\n{\n  "n": 1\n}\n\n[3]\n[\n  2,\n  3\n]',
    );
  });

  it('写不成 JSON 的值不让整段失败', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(renderInspected([loop])).toBe('[object Object]');
    expect(renderInspected([undefined])).toBe('undefined');
  });
});

describe('上级接入：到点只预警不擅停', () => {
  it('alert_only 总时限到点上报 onAlert，不中止程序，程序自然完成后正常返回', async () => {
    const alerts: PtcAlert[] = [];
    const runtime: PtcRuntime = {
      run: async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        req.inspect('跑完了');
        return { ok: true };
      },
    };
    const { run } = makeTool({
      code: 'const x = 1;',
      runtime,
      totalTimeoutMs: 20,
      watchMode: 'alert_only',
      onAlert: (alert) => alerts.push(alert),
    });
    const result = await run();
    const text = textOf(result);
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]?.kind).toBe('total');
    expect(alerts[0]?.limitMs).toBe(20);
    expect(alerts[0]?.message).toContain('总时限');
    expect(result.isError).toBeFalsy();
    expect(text).toContain('跑完了');
  });

  it('alert_only 总时限到点只报一次，过了时限也不 0 毫秒空转狂发，按重报间隔再报', async () => {
    const alerts: PtcAlert[] = [];
    const runtime: PtcRuntime = {
      run: async (req) => {
        // 跑过时限 1 秒：重报间隔是几分钟，这 1 秒里只该报一次。
        await new Promise((resolve) => setTimeout(resolve, 1000));
        req.inspect('跑完了');
        return { ok: true };
      },
    };
    const { run } = makeTool({
      code: 'const x = 1;',
      runtime,
      totalTimeoutMs: 20,
      watchMode: 'alert_only',
      onAlert: (alert) => alerts.push(alert),
    });
    const result = await run();
    expect(alerts.filter((alert) => alert.kind === 'total')).toHaveLength(1);
    expect(result.isError).toBeFalsy();
  });

  it('alert_only 子调用到点上报 onAlert，不掐断工具，工具自然完成后正常返回', async () => {
    const alerts: PtcAlert[] = [];
    const slow = fakeTool(
      'slow',
      () => new Promise((resolve) => setTimeout(() => resolve(toolResult('慢慢跑完了')), 60)),
    );
    const { run } = makeTool({
      code: 'const r = await slow({ value: "x" }); inspect(r.text);',
      tools: { slow },
      perCallTimeoutMs: 20,
      watchMode: 'alert_only',
      onAlert: (alert) => alerts.push(alert),
    });
    const result = await run();
    const text = textOf(result);
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts[0]?.kind).toBe('subcall');
    expect(alerts[0]?.tool).toBe('slow');
    expect(alerts[0]?.message).toContain('slow');
    expect(result.isError).toBeFalsy();
    expect(text).toContain('慢慢跑完了');
  });
});
