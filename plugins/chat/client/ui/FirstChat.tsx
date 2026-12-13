import { CHAT_COMPOSER, useService } from '@host';

/** 群插件第一次打开自动建的那个群叫这个名字（plugins/groups/state.mjs 的 DEFAULT_GROUP_NAME）。 */
export const MAIN_CHAT_GROUP_NAME = '主对话';

/** 文字照 Antigravity 交回的推荐版（首次打开.md「定下的做法」第 2 条）。 */
const EXAMPLES: readonly string[] = [
  '冰箱有鸡蛋和番茄，晚饭做什么？',
  '帮我看看桌面文件，给个整理方案',
  '帮我写段请假消息发给领导',
  '查查高铁票改签最多能改几次',
  '帮我安排下周末聚餐的准备步骤',
  '你和你的帮手都能帮我做些什么？',
];

/**
 * 「主对话」里一句话还没说时的空状态：两句都用风的口吻，说清在跟谁说话、能做什么，下面 6 条示例。
 * 不写「和风的对话」：「和风」会被读成日式和风。
 * 示例点了只填进输入框、光标放末尾，按回车才发：文件类示例一点就发会吓人。
 */
export function FirstChat({ sessionId }: { readonly sessionId: string }) {
  const composer = useService(CHAT_COMPOSER);

  function fill(text: string): void {
    if (sessionId !== '' && composer !== undefined) composer.setDraft(sessionId, text);
    else document.querySelector<HTMLTextAreaElement>('.composer-field')?.focus();
  }

  return (
    <div className="flow-empty first-chat" data-kind="first-chat">
      <p className="flow-empty-title">我是风，有事直接说。</p>
      <p className="flow-hint">写东西、查资料、整理文件，都能交给我。</p>
      <ul className="first-chat-examples" aria-label="示例问题，点一下填进输入框">
        {EXAMPLES.map((example) => (
          <li key={example}>
            <button type="button" className="first-chat-example" onClick={() => fill(example)}>
              <span className="first-chat-tag">示例</span>
              <span className="first-chat-text">{example}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
