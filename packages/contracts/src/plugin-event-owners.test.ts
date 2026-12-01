import { describe, expect, it } from 'vitest';
import {
  ACP_DRIVER_PLUGIN_ID,
  BASE_PLUGIN_EVENT_OWNERS,
  PLUGIN_COMMAND_ROUTES,
  PLUGIN_EVENT_OWNERS,
  PLUGIN_TARGET_FIELD,
  isBasePluginEvent,
  isPluginCommandForTarget,
  pluginEventOwner,
  withPluginSource,
} from './plugin-event-owners';

describe('插件事件归属表', () => {
  it('任务清单状态只归任务清单，群与审批各有自己的插件', () => {
    expect(PLUGIN_EVENT_OWNERS['task-board/state']).toBe('task-board');
    expect(PLUGIN_EVENT_OWNERS['groups/timeline']).toBe('groups');
    expect(PLUGIN_EVENT_OWNERS['approvals/state']).toBe('approvals');
  });

  it('按类型查归属，未知值和非字符串返回 undefined', () => {
    expect(pluginEventOwner('task-board/state')).toBe('task-board');
    expect(pluginEventOwner('member/update')).toBeUndefined();
    expect(pluginEventOwner(undefined)).toBeUndefined();
  });

  it('基座监听表覆盖非渲染事件，并按真实来源放行', () => {
    expect(BASE_PLUGIN_EVENT_OWNERS['task-board/log']).toEqual(['task-board']);
    expect(BASE_PLUGIN_EVENT_OWNERS['acp/state']).toEqual(['acp-driver', 'member-marvis']);
    expect(isBasePluginEvent('task-board/log', 'task-board')).toBe(true);
    expect(isBasePluginEvent('task-board/log', 'sample-panel')).toBe(false);
    expect(isBasePluginEvent('not/registered', 'sample-panel')).toBe(false);
  });

  // 2026-11-27 查出体检的两个事件只在界面放行表里、不在基座广播表里：基座从没把体检结果发出来，
  // 体检卡一直写「还没查」，设置页一直写「体检还没出结果」，e2e 全靠往界面直接塞事件才没发现。
  it('界面放行的事件，基座都按同一个来源广播出来', () => {
    for (const [type, owner] of Object.entries(PLUGIN_EVENT_OWNERS)) {
      expect(BASE_PLUGIN_EVENT_OWNERS[type], type).toContain(owner);
    }
  });

  it('ACP 命令按目标和允许来源登记，来源与目标不混用', () => {
    expect(PLUGIN_COMMAND_ROUTES['acp/command']).toEqual({
      target: ACP_DRIVER_PLUGIN_ID,
      sources: ['dispatch', 'groups', 'render-run'],
    });
    const command = {
      type: 'acp/command',
      pluginId: 'groups',
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
    };
    expect(isPluginCommandForTarget(command.type, command, ACP_DRIVER_PLUGIN_ID)).toBe(true);
    expect(
      isPluginCommandForTarget(
        command.type,
        { ...command, pluginId: 'render-run' },
        ACP_DRIVER_PLUGIN_ID,
      ),
    ).toBe(true);
    expect(
      isPluginCommandForTarget(
        command.type,
        { ...command, pluginId: 'sample-panel' },
        ACP_DRIVER_PLUGIN_ID,
      ),
    ).toBe(false);
    expect(
      isPluginCommandForTarget(
        command.type,
        { ...command, [PLUGIN_TARGET_FIELD]: 'task-board' },
        ACP_DRIVER_PLUGIN_ID,
      ),
    ).toBe(false);
    expect(isPluginCommandForTarget('member/update', command, ACP_DRIVER_PLUGIN_ID)).toBe(false);
  });

  it('基座只覆盖来源，不覆盖命令目标', () => {
    expect(
      withPluginSource(
        {
          type: 'acp/command',
          pluginId: 'forged',
          [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
          op: 'pause-all',
        },
        'dispatch',
      ),
    ).toEqual({
      type: 'acp/command',
      pluginId: 'dispatch',
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op: 'pause-all',
    });
  });
});
