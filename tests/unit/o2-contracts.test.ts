import { describe, expect, it } from 'vitest';
import {
  GROUPS_STATE_EVENT,
  GROUPS_TIMELINE_EVENT,
  MEMBER_UPDATE_EVENT,
  parseGroupsTimelineEvent,
  parsePluginEvent,
} from '../../packages/contracts/src/index';

/** O2：群会话编号随 ACP 事件过契约守卫不丢；时间线增量事件形状不对就丢掉。 */
describe('O2 契约', () => {
  it('成员更新带的群会话编号过守卫后还在，没带就不凭空出现', () => {
    const base = {
      type: MEMBER_UPDATE_EVENT,
      pluginId: 'acp-driver',
      memberId: 'claude',
      sessionId: 'c1~claude',
      round: 1,
      kind: 'message',
      text: '在',
    };
    expect(parsePluginEvent({ ...base, conversationId: 'c1' })).toMatchObject({
      conversationId: 'c1',
    });
    expect(parsePluginEvent(base)).not.toHaveProperty('conversationId');
    expect(parsePluginEvent({ ...base, conversationId: '' })).not.toHaveProperty('conversationId');
  });

  it('翻页回应带的那一页过守卫后还在，别的群状态不凭空多出来', () => {
    const page = { messages: [{ id: 'msg-1' }], nextCursor: 'c-1', hasMore: true };
    const base = { type: GROUPS_STATE_EVENT, pluginId: 'groups', state: { sessionId: 's1' } };
    expect(parsePluginEvent({ ...base, page })).toEqual({ ...base, page });
    expect(parsePluginEvent(base)).not.toHaveProperty('page');
    expect(parsePluginEvent({ ...base, page: undefined })).not.toHaveProperty('page');
  });

  it('时间线增量要有会话号、条目带编号、在回话名单是字符串', () => {
    const event = {
      type: GROUPS_TIMELINE_EVENT,
      pluginId: 'groups',
      sessionId: 'c1',
      items: [{ id: 'msg-1', role: 'message', text: '在' }],
      running: ['claude'],
    };
    expect(parsePluginEvent(event)).toEqual(event);
    expect(parseGroupsTimelineEvent({ ...event, items: [{ role: 'message' }] })).toBeNull();
    expect(parseGroupsTimelineEvent({ ...event, running: [1] })).toBeNull();
    expect(parseGroupsTimelineEvent({ ...event, sessionId: '' })).toBeNull();
  });
});
