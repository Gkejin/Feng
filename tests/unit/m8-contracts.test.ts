import { describe, expect, it } from 'vitest';

const {
  GROUPS_COMMAND_EVENT,
  GROUPS_STATE_EVENT,
  GROUPS_PREVIEW_EVENT,
  AVATAR_UPDATED_EVENT,
  parsePluginEvent,
  parsePluginCommand,
} = await import('../../packages/contracts/src/index');

describe('M8 群契约', () => {
  it('群命令事件进入白名单', () => {
    const command = parsePluginCommand({
      type: 'plugin:event',
      pluginId: 'groups',
      requestId: 'r-1',
      event: GROUPS_COMMAND_EVENT,
      payload: { op: 'state' },
    });
    expect(command).toMatchObject({ event: GROUPS_COMMAND_EVENT, payload: { op: 'state' } });
  });

  it('群状态、预览与头像事件过守卫', () => {
    expect(
      parsePluginEvent({
        type: GROUPS_STATE_EVENT,
        pluginId: 'groups',
        state: { activeGroupId: 'g-1' },
      }),
    ).toMatchObject({ type: GROUPS_STATE_EVENT });
    expect(
      parsePluginEvent({
        type: GROUPS_PREVIEW_EVENT,
        pluginId: 'groups',
        instanceId: 'preview-1',
        opens: 1,
      }),
    ).toMatchObject({ type: GROUPS_PREVIEW_EVENT });
    expect(
      parsePluginEvent({
        type: AVATAR_UPDATED_EVENT,
        pluginId: 'groups',
        view: { source: 'default', icon: 'Crown' },
      }),
    ).toMatchObject({ type: AVATAR_UPDATED_EVENT });
  });
});
