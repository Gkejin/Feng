import { parseMemberFengStateEvent, type FengMcpServer } from '@feng/contracts';
import { useEffect, useId, useState } from 'react';
import { messageOf } from '@host';
import './feng-mcp.css';

/** 插件迟迟不回话就算读不到。 */
const READ_TIMEOUT_MS = 8_000;

/** 这一项只认 MCP 服务器的两个动作；系统提示词的回执归「固定规矩」。 */
const MCP_OPS: ReadonlySet<string> = new Set(['mcpGet', 'mcpSet']);

type McpState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'ready'; readonly servers: readonly FengMcpServer[] };

/**
 * 成员组风那一块里的「外部工具」：风根目录 MCP服务器.json 里列的每一台一个开关，
 * 打开的风才会接上用；改了写回那份文件，从下一次派活起生效。读写都经风成员插件。
 */
export function FengMcp({ highlighted }: { readonly highlighted: boolean }) {
  const [state, setState] = useState<McpState>({ kind: 'loading' });
  const [pending, setPending] = useState('');
  const [problem, setProblem] = useState('');
  const labelId = useId();

  useEffect(() => {
    const api = window.fengApp;
    const off = api.onPluginEvent((raw) => {
      const event = parseMemberFengStateEvent(raw);
      if (event === null || !MCP_OPS.has(event.state.op)) return;
      const { op, mcp, error } = event.state;
      if (mcp !== undefined) {
        setState({ kind: 'ready', servers: mcp.servers });
      } else if (op === 'mcpGet' && error !== undefined) {
        setState({ kind: 'failed', reason: error });
      }
      if (op === 'mcpSet') {
        setPending('');
        setProblem(error ?? '');
      }
    });
    const timer = window.setTimeout(() => {
      setState((current) =>
        current.kind === 'loading'
          ? { kind: 'failed', reason: '「风成员」插件没有回话，到设置的「插件」里看看它开着没有' }
          : current,
      );
    }, READ_TIMEOUT_MS);
    api.memberFengCommand({ op: 'mcpGet' }).catch((error: unknown) => {
      setState({ kind: 'failed', reason: messageOf(error) });
    });
    return () => {
      window.clearTimeout(timer);
      off();
    };
  }, []);

  function toggle(server: FengMcpServer): void {
    setPending(server.name);
    setProblem('');
    window.fengApp
      .memberFengCommand({ op: 'mcpSet', server: server.name, enabled: !server.enabled })
      .catch((error: unknown) => {
        setPending('');
        setProblem(messageOf(error));
      });
  }

  return (
    <div
      className={'settings-group-row settings-feng-mcp' + (highlighted ? ' is-flash' : '')}
      data-settings-key="dispatch.feng.mcp"
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          外部工具
        </span>
        <p className="settings-field-description">
          {state.kind === 'failed'
            ? `现在读不到：${state.reason}`
            : state.kind === 'loading'
              ? '正在读…'
              : state.servers.length === 0
                ? '还没有接入外部工具'
                : '开启后风才会用这些工具，从下一件任务起生效'}
        </p>
        {problem === '' ? null : (
          <p className="settings-field-error" role="alert">
            没能改开关：{problem}
          </p>
        )}
      </div>
      {state.kind === 'ready' && state.servers.length > 0 ? (
        <ul className="settings-feng-mcp-list" aria-labelledby={labelId}>
          {state.servers.map((server) => (
            <li key={server.name} className="settings-feng-mcp-item">
              <span className="settings-feng-mcp-name" title={server.url}>
                {server.note ?? server.name}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={server.enabled}
                aria-label={server.note ?? server.name}
                className={'settings-switch' + (server.enabled ? ' is-on' : '')}
                disabled={pending !== ''}
                onClick={() => toggle(server)}
              >
                <span className="settings-switch-thumb" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
