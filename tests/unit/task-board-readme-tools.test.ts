import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EXECUTOR_TOOL_NAMES, SCHEDULER_TOOL_NAMES } from '../../plugins/dispatch/mcp/core.mjs';

// 工具清单写在任务中心的功能文件里（唯一出处），不看生成出来的页面。
const README = fileURLToPath(new URL('../../docs/功能/task-board.json', import.meta.url));

/** README「主助手与成员工具」那行用反引号列出的工具名（去重）。 */
function listedTools(): string[] {
  const text = readFileSync(README, 'utf8');
  const row = text.split('\n').find((line) => line.includes('主助手与成员工具'));
  if (!row)
    throw new Error('README 找不到「主助手与成员工具」这行，工具清单换了地方就同步改这份测试');
  return [
    ...new Set(
      [...row.matchAll(/`([a-z][a-z0-9_]*)`/g)]
        .map((m) => m[1])
        .filter((name): name is string => name !== undefined),
    ),
  ];
}

describe('task-board README 的 MCP 工具清单跟实际一致', () => {
  it('README 不把已移走的 Gemini 工具列进任务中心工具清单', () => {
    const text = readFileSync(README, 'utf8');
    expect(text).not.toMatch(/gemini_(ask|result)/);
    expect(listedTools().filter((name) => name.startsWith('gemini'))).toEqual([]);
  });

  it('列的工具名等于调度与执行两组工具名的并集，多了少了都报名字', () => {
    const actual = new Set<string>([...SCHEDULER_TOOL_NAMES, ...EXECUTOR_TOOL_NAMES]);
    const listed = new Set<string>(listedTools());
    const missing = [...actual].filter((name) => !listed.has(name));
    const extra = [...listed].filter((name) => !actual.has(name));
    expect(missing, 'README 少了这些工具').toEqual([]);
    expect(extra, 'README 多了这些工具').toEqual([]);
  });
});
