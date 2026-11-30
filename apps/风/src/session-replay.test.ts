import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatReplayReport,
  OK,
  recordedFailures,
  replayCall,
  replayPaths,
} from './session-replay.ts';

const dirs: string[] = [];

afterEach(() => {
  // 测试自己建的临时目录，跑完当场删。
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-replay-'));
  dirs.push(dir);
  return dir;
}

/** 一条模型调用加它当时的结果。 */
function turn(id: string, name: string, args: object, result: string, isError = true): string[] {
  return [
    JSON.stringify({
      role: 'assistant',
      content: [{ type: 'toolCall', id, name, arguments: args }],
    }),
    JSON.stringify({
      role: 'toolResult',
      toolCallId: id,
      toolName: name,
      content: [{ type: 'text', text: result }],
      isError,
    }),
  ];
}

describe('用录好的模型回答回放测工具层', () => {
  it('只挑当时报错的调用，带上模型发的参数和当时的结果', () => {
    const text = [
      ...turn('a', 'run_code', { code: 'inspect(1);' }, '交回结果：1', false),
      ...turn('b', 'run_code', { command: 'git status' }, 'Validation failed for tool "run_code"'),
    ].join('\n');
    expect(recordedFailures(text, 's1')).toEqual([
      {
        session: 's1',
        tool: 'run_code',
        args: { command: 'git status' },
        before: 'Validation failed for tool "run_code"',
      },
    ]);
  });

  it('只读的真跑：读不存在的文件照实报出来；会改东西的换成桩、记下碰过桩', async () => {
    const cwd = tempDir();
    const missing = await replayCall(
      {
        session: 's1',
        tool: 'run_code',
        args: {
          code: `const r = await read({ path: ${JSON.stringify(join(cwd, '没有.md'))} }); inspect(r.text);`,
          description: '读一个不存在的文件',
        },
        before: '程序未正常结束：程序超出内存上限：ENOENT',
      },
      { cwd },
    );
    expect(missing).toMatchObject({ after: '文件或目录不存在', touchedStub: false });
    const stubbed = await replayCall(
      {
        session: 's1',
        tool: 'run_code',
        args: {
          code: 'const r = await bash({ command: "rm -rf /" }); inspect(r.text);',
          description: '跑一条会改东西的命令',
        },
        before: 'x',
      },
      { cwd },
    );
    expect(stubbed).toMatchObject({ after: OK, touchedStub: true });
    expect(
      await replayCall(
        { session: 's1', tool: 'bash', args: { command: 'x' }, before: 'x' },
        { cwd },
      ),
    ).toMatchObject({ skipped: '直呼 bash（会改东西）' });
  });

  it('原来卡在参数校验的，现在过了校验就算修好；碰过桩的别的错不算进比对', async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, 's1.jsonl'),
      [
        ...turn(
          'a',
          'run_code',
          { command: 'git status' },
          'Validation failed for tool "run_code": - code: missing',
        ),
        ...turn(
          'b',
          'run_code',
          {
            code: 'const r = await edit({ path: "a.ts", edits: [] }); inspect(r.text);',
            description: '改文件',
          },
          'Could not find the exact text in a.ts',
        ),
        ...turn(
          'c',
          'run_code',
          { code: 'inspect(process.cwd());', description: '看目录' },
          "'process' is not defined",
        ),
      ].join('\n'),
    );
    const report = await replayPaths([dir], { cwd: dir });
    expect(report.calls).toBe(3);
    expect(report.touchedStub).toBe(1);
    expect(report.kinds.find((item) => item.kind === 'run_code 只给了 command')).toMatchObject({
      before: 1,
      fixed: 1,
    });
    expect(report.kinds.find((item) => item.kind === '当成 Node 去用')).toMatchObject({
      before: 1,
      still: 1,
    });
    expect(formatReplayReport(report)).toContain('碰过桩');
  });
});
