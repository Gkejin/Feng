import { useEffect, useId, useState } from 'react';
import { controlledFileCommand, messageOf } from '../../host';

/**
 * 设置页「Magpie 换模型」一节里的「插件文件夹位置」：风自动写好一个插件文件夹，用户在 Magpie 的
 * Plugins → Add a plugin 里选它，风就出现在 Magpie 的 Agents 页，能在那里给风换模型。
 * 文件夹由壳按风现在的家现写（受控来源「Magpie插件」），界面只要位置。
 */
export function FengMagpie({ highlighted }: { readonly highlighted: boolean }) {
  const [copied, setCopied] = useState(false);
  // null：没出错；空串：没复制成，壳没给原因。
  const [problem, setProblem] = useState<string | null>(null);
  const labelId = useId();
  // 「Magpie 换模型」是可选的内置插件：在插件中心里关掉了，这一行就不出现（整节由设置页一起收掉）。
  const [pluginOn, setPluginOn] = useState(true);
  useEffect(() => {
    const read = (): void => {
      void window.fengApp
        .getSettings()
        .then((view) => {
          const disabled = view.values['plugins.disabled'];
          setPluginOn(!(Array.isArray(disabled) && disabled.includes('magpie-agent')));
        })
        .catch(() => undefined);
    };
    read();
    return window.fengApp.onSettingsChange(() => read());
  }, []);

  async function copy(): Promise<void> {
    setCopied(false);
    setProblem(null);
    try {
      const result = await controlledFileCommand('Magpie插件', '风', 'copyPath');
      if (!result.ok) {
        setProblem(result.reason ?? '');
        return;
      }
      setCopied(true);
    } catch (error: unknown) {
      setProblem(messageOf(error));
    }
  }

  if (!pluginOn) return null;
  return (
    <div
      className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
      data-settings-key="dispatch.feng.magpie"
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          插件文件夹位置
        </span>
        <p className="settings-field-description" role="status">
          {copied
            ? '已复制：到 Magpie 的 Plugins（插件）→ Add a plugin（添加插件）粘贴这个位置'
            : '先点「复制位置」，再到 Magpie 的 Plugins（插件）→ Add a plugin（添加插件）粘贴这个位置'}
        </p>
        {problem === null ? null : (
          <p className="settings-field-error" role="alert">
            {problem === '' ? '没能复制位置，再点一次试试' : `没能复制位置：${problem}`}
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
