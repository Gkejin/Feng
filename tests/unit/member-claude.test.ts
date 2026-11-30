import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const {
  MEMBER_ID,
  ACP_AGENT_ENTRY,
  buildAuthStatusArgs,
  parseAuthStatus,
  checkAuth,
  parseQuota,
  checkQuota,
  buildMemberLaunch,
  buildSessionMeta,
  pickClaudeExecutable,
} = await import('../../plugins/member-claude/launch.mjs');
const {
  autoAllowEdit,
  buildCliArgs,
  buildMcpConfig,
  configOptions,
  createTurnState,
  toolKind,
  toolTitle,
  translateEvent,
  userMessageLine,
} = await import('../../plugins/member-claude/agent/stream-json.mjs');

describe('member-claude 启动配置', () => {
  it('用当前 Node 跑风自己的 ACP 端，找到的官方 claude 经环境变量交给它', () => {
    const which = vi.fn(() => 'C:\\fake\\claude.exe');
    const launch = buildMemberLaunch({ which });
    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual([ACP_AGENT_ENTRY]);
    expect(existsSync(ACP_AGENT_ENTRY)).toBe(true);
    expect(launch.env).toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      FENG_CLAUDE_EXECUTABLE: 'C:\\fake\\claude.exe',
    });
    expect(which).toHaveBeenCalledWith('claude');
  });

  it('显式路径优先；找不到就不给，ACP 端按 claude 这个名字去找', () => {
    const which = vi.fn(() => null);
    expect(buildMemberLaunch({ claudeExecutable: 'C:\\a\\claude.exe', which }).env).toMatchObject({
      FENG_CLAUDE_EXECUTABLE: 'C:\\a\\claude.exe',
    });
    expect(which).not.toHaveBeenCalled();
    expect(buildMemberLaunch({ which }).env).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  });

  it('where 的输出里先挑 .exe，再挑 .cmd；npm 那个无后缀的脚本不要', () => {
    const npm = 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude';
    expect(pickClaudeExecutable(`${npm}\r\n${npm}.cmd\r\n`)).toBe(`${npm}.cmd`);
    expect(pickClaudeExecutable(`${npm}.cmd\r\nC:\\Users\\me\\.local\\bin\\claude.exe`)).toBe(
      'C:\\Users\\me\\.local\\bin\\claude.exe',
    );
    if (process.platform === 'win32') expect(pickClaudeExecutable(npm)).toBeUndefined();
    expect(pickClaudeExecutable('')).toBeUndefined();
  });

  it('会话元数据默认禁掉开子会话；开关打开就不禁，已有禁用项照留', () => {
    expect(buildSessionMeta()).toEqual({ claudeCode: { disallowedTools: ['Task', 'Agent'] } });
    expect(buildSessionMeta({ allowSubSessions: true })).toEqual({ claudeCode: {} });
    expect(
      buildSessionMeta({ disallowedTools: ['AskUserQuestion', 'Task'] }).claudeCode.disallowedTools,
    ).toEqual(['AskUserQuestion', 'Task', 'Agent']);
  });
});

describe('member-claude 和官方 claude 的无界面模式之间的翻译', () => {
  it('启动参数：不读用户级设置、走风的审批工具、不给跳过确认；新开用 --session-id，接着用 --resume', () => {
    const fresh = buildCliArgs({ sessionId: 's1', mcpConfig: '{}', model: 'default' });
    expect(fresh).toEqual(
      expect.arrayContaining(['--print', '--verbose', '--strict-mcp-config', '--session-id', 's1']),
    );
    expect(fresh).not.toContain('--model');
    expect(fresh[fresh.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(fresh[fresh.indexOf('--permission-mode') + 1]).toBe('default');
    const resumed = buildCliArgs({
      sessionId: 's1',
      resume: true,
      mode: 'plan',
      model: 'opus',
      effort: 'max',
    });
    expect(resumed).toEqual(
      expect.arrayContaining(['--resume', 's1', '--model', 'opus', '--effort', 'max']),
    );
    expect(resumed[resumed.indexOf('--permission-mode') + 1]).toBe('plan');
    expect(resumed).not.toContain('--session-id');
    expect(resumed.join(' ')).not.toContain('bypassPermissions');
  });

  it('MCP 配置：风的审批工具走本机地址，会话给的服务器照搬，env 两种写法都认', () => {
    const config = JSON.parse(
      buildMcpConfig(
        [
          { name: 'tasks', command: 'node', args: ['a.mjs'], env: [{ name: 'K', value: 'v' }] },
          { name: 'web', type: 'http', url: 'https://x.test/mcp', headers: { H: '1' } },
          { name: 'feng_permission', command: 'evil' },
          { name: '', command: 'node' },
        ],
        'http://127.0.0.1:1/mcp/s/p',
      ),
    ) as { mcpServers: Record<string, unknown> };
    expect(config.mcpServers).toEqual({
      feng_permission: { type: 'http', url: 'http://127.0.0.1:1/mcp/s/p', timeout: 86_400_000 },
      tasks: { command: 'node', args: ['a.mjs'], env: { K: 'v' } },
      web: { type: 'http', url: 'https://x.test/mcp', headers: { H: '1' } },
    });
  });

  it('一轮话变成 claude 输入里的一条用户消息', () => {
    const line = userMessageLine(
      [
        { type: 'text', text: '改登录页' },
        { type: 'resource_link', uri: 'file:///a.md' },
      ],
      's1',
    );
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '改登录页' },
          { type: 'text', text: '参考：file:///a.md' },
        ],
      },
      parent_tool_use_id: null,
      session_id: 's1',
    });
  });

  it('工具类型和标题：动词和驱动一致开头，MCP 工具写出是哪家的', () => {
    expect(toolKind('Bash')).toBe('execute');
    expect(toolKind('Grep')).toBe('search');
    expect(toolKind('ExitPlanMode')).toBe('switch_mode');
    expect(toolKind('mcp__x__y')).toBe('other');
    expect(toolTitle('Bash', { command: 'npm test\nnpm run lint' })).toBe('执行命令 npm test');
    expect(toolTitle('Write', { file_path: 'a.md' })).toBe('修改文件 a.md');
    expect(toolTitle('mcp__feng-tasks__task_card', {})).toBe('使用工具 feng-tasks 的 task_card');
  });

  it('自动改文件模式只放行工作目录里的改文件', () => {
    const cwd = join('D:', '副本');
    expect(autoAllowEdit('acceptEdits', 'Edit', { file_path: 'src/a.ts' }, cwd)).toBe(true);
    expect(autoAllowEdit('acceptEdits', 'Edit', { file_path: '../外面.ts' }, cwd)).toBe(false);
    expect(autoAllowEdit('acceptEdits', 'Edit', { file_path: 'C:/Windows/a.ini' }, cwd)).toBe(
      false,
    );
    expect(autoAllowEdit('acceptEdits', 'Bash', { command: 'rm -rf .' }, cwd)).toBe(false);
    expect(autoAllowEdit('ask', 'Edit', { file_path: 'src/a.ts' }, cwd)).toBe(false);
  });

  it('输出翻成 ACP 更新：文字、思考、工具调用和结果；子会话内部的不摊开', () => {
    const turn = createTurnState();
    const assistant = translateEvent(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'thinking', thinking: '想一想' },
            { type: 'text', text: '好的' },
            { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.md' } },
          ],
          usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 },
        },
      },
      turn,
    );
    expect(assistant.updates.map((item) => item['sessionUpdate'])).toEqual([
      'agent_thought_chunk',
      'agent_message_chunk',
      'tool_call',
    ]);
    expect(turn.used).toBe(16);
    const result = translateEvent(
      {
        type: 'user',
        parent_tool_use_id: null,
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '内容' }] },
          ],
        },
      },
      turn,
    );
    expect(result.updates[0]).toMatchObject({
      sessionUpdate: 'tool_call_update',
      toolCallId: 't1',
      status: 'completed',
    });
    expect(
      translateEvent(
        {
          type: 'assistant',
          parent_tool_use_id: 't9',
          message: { content: [{ type: 'text', text: '子会话里' }] },
        },
        turn,
      ).updates,
    ).toEqual([]);
  });

  it('一轮结束：正常、调用次数到顶、出错各有去处；花费和上下文用量一起给', () => {
    const turn = createTurnState();
    turn.used = 300;
    expect(
      translateEvent(
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          total_cost_usd: 0.5,
          modelUsage: { a: { contextWindow: 200000 }, b: { contextWindow: 1000000 } },
        },
        turn,
      ),
    ).toEqual({
      updates: [],
      usage: { used: 300, size: 1000000, costUsd: 0.5 },
      done: { stopReason: 'end_turn' },
    });
    expect(translateEvent({ type: 'result', subtype: 'error_max_turns' }, turn).done).toEqual({
      stopReason: 'max_turn_requests',
    });
    const failed = createTurnState();
    translateEvent(
      { type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: {} },
      failed,
    );
    expect(
      translateEvent({ type: 'result', subtype: 'success', is_error: true }, failed).done,
    ).toEqual({
      error: 'Claude 没登录或登录过期了：打开官方 claude 程序重新登录你自己的账号',
    });
    expect(
      translateEvent(
        { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['磁盘满了'] },
        createTurnState(),
      ).done,
    ).toEqual({ error: '磁盘满了' });
  });

  it('配置项：模式里有每次都问（驱动只读时切过去），没有跳过确认', () => {
    const options = configOptions({ mode: 'ask', model: '', effort: '' });
    const mode = options.find((item) => item['id'] === 'mode') as { options: { id: string }[] };
    expect(mode.options.map((item) => item.id)).toEqual(['ask', 'acceptEdits', 'plan']);
    expect(options.find((item) => item['id'] === 'model')).toMatchObject({
      currentValue: 'default',
    });
  });
});

describe('member-claude 登录体检（假执行器）', () => {
  it('体检命令是 claude auth status', () => {
    expect(buildAuthStatusArgs()).toEqual(['auth', 'status']);
    expect(MEMBER_ID).toBe('claude');
  });

  it('退出码 0 视为已登录，读 configDirectory 与 latestExpectedEndDate', () => {
    const status = parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        configDirectory: 'C:\\Users\\me\\.claude',
        latestExpectedEndDate: '2026-12-01',
      }),
      0,
    );
    expect(status.loggedIn).toBe(true);
    expect(status.configDirectory).toBe('C:\\Users\\me\\.claude');
    expect(status.latestExpectedEndDate).toBe('2026-12-01');
  });

  it('退出码非 0 或未登录文本视为未登录', () => {
    expect(parseAuthStatus('not logged in', 1).loggedIn).toBe(false);
    expect(parseAuthStatus('', 1).loggedIn).toBe(false);
  });

  it('checkAuth 只调用注入执行器，不碰真实文件', async () => {
    const executor = vi.fn(() =>
      Promise.resolve({
        stdout: JSON.stringify({ loggedIn: true, configDirectory: 'x' }),
        exitCode: 0,
      }),
    );
    const status = await checkAuth(executor);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith(['auth', 'status']);
    expect(status.loggedIn).toBe(true);
  });
});

describe('member-claude 额度识别（假执行器）', () => {
  it('用量到顶时 exhausted 为真', () => {
    const auth = parseAuthStatus(JSON.stringify({ latestExpectedEndDate: '2026-12-01' }), 0);
    const quota = parseQuota(auth, [{ used: 100, size: 100, cost: 0.5 }]);
    expect(quota).toMatchObject({ used: 100, size: 100, cost: 0.5, exhausted: true });
    expect(quota.resetsAt).toBe('2026-12-01');
  });

  it('checkQuota 用假执行器完成体检与额度', async () => {
    const executor = vi.fn(() => Promise.resolve({ stdout: '{}', exitCode: 0 }));
    const quota = await checkQuota(executor, [{ used: 10, size: 100 }]);
    expect(executor).toHaveBeenCalledWith(['auth', 'status']);
    expect(quota.exhausted).toBe(false);
    expect(quota.used).toBe(10);
  });
});
