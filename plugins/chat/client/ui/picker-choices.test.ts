import { describe, expect, it } from 'vitest';
import type { SessionView } from '@host';
import { sessionChoices } from './MentionList';
import { exportedMarkdownOf, sessionQuote } from './session-quote';
import { filterSlashCommands, SLASH_COMMANDS } from './SlashPicker';

function session(
  id: string,
  title: string,
  updatedAt: number,
  more: Partial<SessionView> = {},
): SessionView {
  return { id, groupId: 'g', title, archived: false, updatedAt, ...more };
}

describe('@ 会话、斜杠命令列什么（走查第 96 条）', () => {
  it('@ 会话：按标题筛，新的在前，当前、归档、删掉的不列', () => {
    const all = [
      session('a', '改登录页', 1),
      session('b', '登录接口', 3),
      session('cur', '登录现在这个', 9),
      session('old', '登录归档', 5, { archived: true }),
      session('gone', '登录删了', 6, { deletedAt: 7 }),
      session('c', '别的事', 2),
    ];
    expect(sessionChoices(all, 'cur', '登录').map((item) => item.id)).toEqual(['b', 'a']);
    expect(sessionChoices(all, 'cur', '').map((item) => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('@ 会话挂成引用：写明是哪个会话，太长只留最近一段', () => {
    expect(sessionQuote('改登录页', '# 改登录页\n内容')).toEqual({
      kind: 'add',
      from: '会话「改登录页」',
      text: '# 改登录页\n内容',
    });
    const long = sessionQuote('长', '前面很多字最近一段', 4);
    expect(long).toEqual({ kind: 'add', from: '会话「长」（最近一段）', text: '最近一段' });
  });

  it('只认这一次要的那份会话记录', () => {
    const event = {
      type: 'groups/state',
      pluginId: 'groups',
      state: { export: { requestId: 'r1', markdown: '# 记录' } },
    };
    expect(exportedMarkdownOf(event, 'r1')).toBe('# 记录');
    expect(exportedMarkdownOf(event, 'r2')).toBeNull();
    expect(exportedMarkdownOf({ ...event, pluginId: 'other' }, 'r1')).toBeNull();
  });

  it('斜杠命令按名字和搜词筛，大小写、空格不计', () => {
    expect(filterSlashCommands(SLASH_COMMANDS, '').length).toBe(SLASH_COMMANDS.length);
    expect(filterSlashCommands(SLASH_COMMANDS, '导出').map((item) => item.id)).toEqual([
      'chat.exportSession',
    ]);
    expect(filterSlashCommands(SLASH_COMMANDS, 'NEW').map((item) => item.id)).toEqual([
      'groups.newSession',
    ]);
  });
});
