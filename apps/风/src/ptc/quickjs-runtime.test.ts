// 真运行时 quickjs-emscripten：TypeScript 转 JS 后在隔离的 WASM 里执行；工具仍经桥走原生实现。
// 这里验证真运行时下的调多个工具、总时限、内存上限、出错带回子调用与交回截断。
import { Type } from 'typebox';
import { describe, expect, it } from 'vitest';
import type { AnyAgentTool } from '@feng/agent-core';
import type { ToolDefinition } from '../tools/types.ts';
import { createQuickJsRuntime } from './quickjs-runtime.ts';
import { createRunCodeToolDefinition } from './run-code.ts';
import type { PtcAlert, PtcSubcallEvent, PtcWatchMode } from './types.ts';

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
  toolDefinitions?: ToolDefinition[];
  onSubcall?: (event: PtcSubcallEvent) => void;
  totalTimeoutMs?: number;
  perCallTimeoutMs?: number;
  maxReturnBytes?: number;
  memoryLimitBytes?: number;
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
    runtime: createQuickJsRuntime({ memoryLimitBytes: options.memoryLimitBytes }),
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
        { code: options.code, description: '真运行时测试' },
        undefined,
        undefined,
        { cwd: process.cwd() },
      ),
  };
}

type RunResult = Awaited<ReturnType<ReturnType<typeof makeTool>['run']>>;

function textOf(result: RunResult): string {
  const part = result.content[0];
  return part?.type === 'text' ? part.text : '';
}

describe('quickjs 真运行时', () => {
  it('一段 TypeScript 代码调两个工具，只有 inspect 的值交回对话', async () => {
    const events: PtcSubcallEvent[] = [];
    const { run } = makeTool({
      code: [
        'const a: { text: string } = await first({ value: "甲" });',
        'const b = await second({ value: "乙" });',
        'inspect(a.text, b.text);',
      ].join('\n'),
      onSubcall: (event) => events.push(event),
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBeFalsy();
    expect(text).toContain('first:甲');
    expect(text).toContain('second:乙');
    expect(text).toContain('交回结果');
    expect(events.map((event) => event.tool)).toEqual(['first', 'second']);
    expect(result.details.subcallEvents).toHaveLength(2);
  });

  it('默认 QuickJS 里没有文件、网络和 Node 能力，只有注入的工具', async () => {
    const { run } = makeTool({
      code: 'inspect(typeof require, typeof process, typeof fetch, typeof first);',
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBeFalsy();
    expect(text).toContain('undefined');
    expect(text).toContain('function');
  });

  it('死循环被总时限打断，不用等它自己结束', async () => {
    const { run } = makeTool({ code: 'while (true) {}', totalTimeoutMs: 100 });
    const started = Date.now();
    const result = await run();
    const text = textOf(result);

    expect(Date.now() - started).toBeLessThan(3000);
    expect(result.isError).toBe(true);
    expect(text).toContain('总时限');
  });

  it('显式长命令能延长 QuickJS 总时限，不会被初始时限提前掐断', async () => {
    const shell: AnyAgentTool = {
      name: 'shell',
      label: 'shell',
      description: 'shell 测试工具',
      parameters: Type.Object({ timeout: Type.Number() }),
      execute: () =>
        new Promise((resolve) => setTimeout(() => resolve(toolResult('长命令跑完了')), 1200)),
    };
    // 初始时限要比 QuickJS 起来并调到 shell 的时间宽裕：检查机器慢时 40ms 不够，
    // 还没调到 shell 就被初始时限掐掉，测不到「延长」这件事。长命令本身远长于初始时限。
    const { run } = makeTool({
      code: 'const r = await shell({ timeout: 1 }); inspect(r.text);',
      tools: { shell },
      toolDefinitions: [shell],
      totalTimeoutMs: 400,
    });
    const started = Date.now();
    const result = await run();
    const text = textOf(result);

    // 先看结果再看耗时：没延长时报错文字比耗时更能说明哪里坏了。
    expect(result.isError).toBeFalsy();
    expect(text).toContain('长命令跑完了');
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
  });

  it('alert_only 到总时限只预警：不收工、不卡在收尾，等子调用自然跑完照常交回', async () => {
    const alerts: PtcAlert[] = [];
    const slow = fakeTool(
      'slow',
      () => new Promise((resolve) => setTimeout(() => resolve(toolResult('慢慢跑完了')), 300)),
    );
    const { run } = makeTool({
      code: 'const r = await slow({ value: "x" }); inspect(r.text);',
      tools: { slow },
      totalTimeoutMs: 40,
      perCallTimeoutMs: 5000,
      watchMode: 'alert_only',
      onAlert: (alert) => alerts.push(alert),
    });
    const started = Date.now();
    const result = await run();
    const text = textOf(result);

    expect(Date.now() - started).toBeLessThan(3000);
    expect(alerts.filter((alert) => alert.kind === 'total')).toHaveLength(1);
    expect(result.isError).toBeFalsy();
    expect(text).toContain('慢慢跑完了');
  });

  it('超过内存上限报错，不把进程拖垮', async () => {
    const { run } = makeTool({
      code: 'const big = "x".repeat(4 * 1024 * 1024); inspect(big.length);',
      memoryLimitBytes: 512 * 1024,
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBe(true);
    expect(text).toContain('内存');
  });

  it('sleep 真等，setTimeout 的回调会跑，console.log 和 inspect 一样交回', async () => {
    const { run } = makeTool({
      code: [
        'const started = Date.now();',
        'await sleep(60);',
        'await new Promise((resolve) => setTimeout(resolve, 20));',
        'console.log("等了", Date.now() - started >= 50);',
      ].join('\n'),
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBeFalsy();
    expect(text).toContain('等了');
    expect(text).toContain('true');
  });

  it('没 await 的长定时器不拖住收尾', async () => {
    const { run } = makeTool({ code: 'setTimeout(() => {}, 60000); inspect("先交");' });
    const started = Date.now();
    const result = await run();

    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('先交');
  });

  it('shell 变量写进模板字符串、当成 Node 用 process 时，报错后面补一句改法', async () => {
    const shellVar = makeTool({ code: 'const x = `echo ${PIPESTATUS[0]}`; inspect(x);' });
    const shellText = textOf(await shellVar.run());
    expect(shellText).toContain("'PIPESTATUS' is not defined");
    expect(shellText).toContain('像 shell 变量');
    expect(shellText).toContain('\\${PIPESTATUS}');

    const node = makeTool({ code: 'inspect(process.cwd());' });
    const nodeText = textOf(await node.run());
    expect(nodeText).toContain('没有 Node 的 process');
    expect(nodeText).toContain('first、second');
  });

  it('只给了 command 的 run_code 按一条命令跑', async () => {
    const bash = fakeTool('bash', (_id, args) =>
      Promise.resolve(toolResult(`ran:${String((args as { command?: string }).command)}`)),
    );
    const { definition } = makeTool({ code: '', tools: { bash } });
    const prepared = definition.prepareArguments?.({ command: 'git status', timeout: 30 });
    expect(prepared?.code).toContain('await bash({"command":"git status","timeout":30})');
    expect(prepared?.description).toContain('bash');
    const result = await definition.execute(
      'tc-cmd',
      prepared ?? { code: '', description: '' },
      undefined,
      undefined,
      { cwd: process.cwd() },
    );
    expect(textOf(result)).toContain('ran:git status');
    expect(definition.prepareArguments?.({ code: 'inspect(1);', description: 'x' })).toEqual({
      code: 'inspect(1);',
      description: 'x',
    });
    // 写进 cmd 的：像命令的包成命令，像程序的照程序跑。
    expect(definition.prepareArguments?.({ cmd: 'git log -1' })?.code).toContain(
      'await bash({"command":"git log -1"})',
    );
    expect(
      definition.prepareArguments?.({
        cmd: 'const r = await bash({ command: "ls" }); inspect(r.text);',
      }),
    ).toEqual({
      code: 'const r = await bash({ command: "ls" }); inspect(r.text);',
      description: '跑一段程序（写进了 cmd，按程序处理）',
    });
  });

  it('路径里带 Memory 的报错照原样交回，不当成超内存', async () => {
    const missing = fakeTool('missing', () =>
      Promise.reject(
        new Error("ENOENT: no such file or directory, access 'D:\\workspace\\Memory\\通用记忆.md'"),
      ),
    );
    const { run } = makeTool({
      code: 'const r = await missing({ value: "x" }); inspect(r.text);',
      tools: { missing },
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBe(true);
    expect(text).toContain('ENOENT');
    expect(text).not.toContain('超出内存上限');
  });

  it('程序出错时把错误和已完成的子调用一起交回', async () => {
    const events: PtcSubcallEvent[] = [];
    const { run } = makeTool({
      code: [
        'const a = await first({ value: "成功" });',
        'throw new Error("后面炸了");',
        'inspect(a.text);',
      ].join('\n'),
      onSubcall: (event) => events.push(event),
    });
    const result = await run();
    const text = textOf(result);

    expect(result.isError).toBe(true);
    expect(text).toContain('后面炸了');
    expect(text).toContain('已完成的子调用');
    expect(text).toContain('first:成功');
    expect(events.map((event) => [event.tool, event.ok])).toEqual([['first', true]]);
  });

  it('交回结果超长按 UTF-8 截断，details 标出截断', async () => {
    const { run } = makeTool({
      code: 'inspect("长".repeat(1000));',
      maxReturnBytes: 128,
    });
    const result = await run();
    const text = textOf(result);

    expect(result.details.truncated).toBe(true);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(128);
    expect(text).toContain('已截断');
  });
});

describe('真运行时交回的写法', () => {
  it('每个值单独交回，字符串原样进对话', async () => {
    const { run } = makeTool({
      code: [
        'const a = await first({ value: "甲" });',
        'inspect(a.text + "\\n第二行 \\"引号\\"", { n: 1 });',
      ].join('\n'),
    });
    const text = textOf(await run());
    expect(text).toBe('交回结果：\n[1]\nfirst:甲\n第二行 "引号"\n\n[2]\n{\n  "n": 1\n}');
  });

  it('交回 undefined 不报错', async () => {
    const { run } = makeTool({ code: 'inspect(undefined);' });
    const result = await run();
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe('交回结果：\nnull');
  });
});
