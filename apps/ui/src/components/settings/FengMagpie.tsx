import { useId, useState } from 'react';
import { controlledFileCommand } from '../../host';

/**
 * 成员组风那一块里的「用 Magpie 换模型」：风自动写好一个插件文件夹，用户在 Magpie 的
 * Plugins → Add a plugin 里选它，风就出现在 Magpie 的 Agents 页，能在那里给风换模型。
 * 文件夹由壳按风现在的家现写（受控来源「Magpie插件」），界面只要位置。
 */
export function FengMagpie({ highlighted }: { readonly highlighted: boolean }) {
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState('');
  const labelId = useId();

  async function copy(): Promise<void> {
    setCopied(false);
    setProblem('');
    try {
      const result = await controlledFileCommand('Magpie插件', '风', 'copyPath');
      if (!result.ok) {
        setProblem(result.reason ?? '没成功');
        return;
      }
      setCopied(true);
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div
      className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
      data-settings-key="dispatch.feng.magpie"
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          用 Magpie 换模型
        </span>
        <p className="settings-field-description" role="status">
          {copied
            ? '已复制：到 Magpie 的 Plugins（插件）→ Add a plugin（添加插件）粘贴这个位置'
            : '先点「复制位置」，再到 Magpie 的 Plugins（插件）→ Add a plugin（添加插件）粘贴这个位置'}
        </p>
        {problem === '' ? null : (
          <p className="settings-field-error" role="alert">
            没成功：{problem}
          </p>
        )}
      </div>
      <div className="settings-field-control">
        <button
          type="button"
          className="btn"
          aria-describedby={labelId}
          onClick={() => void copy()}
        >
          复制位置
        </button>
      </div>
    </div>
  );
}
