import { describe, expect, it } from 'vitest';
import {
  askHost,
  HOST_CAPABILITIES,
  HOST_REPLY_EVENT,
  HOST_REQUEST_EVENT,
  hostPermissionOf,
  isHostOp,
  parseHostAskReply,
  parseHostAskRequest,
} from './host-bridge';

function fakeCtx() {
  const listeners = new Set<(payload: unknown) => void>();
  const sent: Record<string, unknown>[] = [];
  return {
    sent,
    listeners,
    on(_event: string, listener: (payload: unknown) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(_event: string, payload: Record<string, unknown>) {
      sent.push(payload);
    },
    reply(payload: unknown) {
      for (const listener of [...listeners]) listener(payload);
    },
  };
}

describe('插件请本体代办的约定', () => {
  it('能力名和清单权限对得上，认不得的不收', () => {
    expect(isHostOp('saveTextFile')).toBe(true);
    expect(isHostOp('formatDisk')).toBe(false);
    expect(hostPermissionOf('saveTextFile')).toBe('host:saveFile');
    expect(hostPermissionOf('pickFolder')).toBe('host:pickFolder');
    expect(HOST_CAPABILITIES.analyzeImage).toBe('analyzeImage');
    expect(isHostOp('analyzeImage')).toBe(true);
    expect(hostPermissionOf('analyzeImage')).toBe('host:analyzeImage');
    expect(HOST_CAPABILITIES.canvasImport).toBe('canvasImport');
    expect(isHostOp('canvasImport')).toBe(true);
    expect(hostPermissionOf('canvasImport')).toBe('host:canvasImport');
    expect(HOST_CAPABILITIES.canvasExportFolder).toBe('canvasExportFolder');
    expect(isHostOp('canvasExportFolder')).toBe(true);
    expect(hostPermissionOf('canvasExportFolder')).toBe('host:canvasExportFolder');
    expect(isHostOp('modelServicesSecret')).toBe(true);
    expect(HOST_CAPABILITIES.modelServicesSecret).toBe('modelServicesSecret');
    expect(hostPermissionOf('modelServicesSecret')).toBe('host:modelServicesSecret');

    expect(hostPermissionOf('taskHandoffFolder')).toBe('host:taskHandoffFolder');
    expect(hostPermissionOf('taskHandoffWrite')).toBe('host:taskHandoffWrite');
    expect(hostPermissionOf('taskHandoffSession')).toBe('host:taskHandoffSession');
    expect(hostPermissionOf('taskDeliveryFile')).toBe('host:taskDeliveryFile');
    expect(isHostOp('taskHandoffFolder')).toBe(true);
    expect(isHostOp('taskHandoffWrite')).toBe(true);
    expect(isHostOp('taskHandoffSession')).toBe(true);
    expect(isHostOp('taskDeliveryFile')).toBe(true);
    expect(HOST_CAPABILITIES.taskHandoffFolder).toBe('taskHandoffFolder');
    expect(HOST_CAPABILITIES.taskHandoffWrite).toBe('taskHandoffWrite');
    expect(HOST_CAPABILITIES.taskHandoffSession).toBe('taskHandoffSession');
    expect(HOST_CAPABILITIES.taskDeliveryFile).toBe('taskDeliveryFile');
  });

  it('四项新能力按各自的形状解析请求', () => {
    const wrap = (op: string, args: Record<string, unknown>) => ({
      type: HOST_REQUEST_EVENT,
      pluginId: 'task-board',
      requestId: 'r-' + op,
      op,
      args,
    });
    const folderArgs = { title: '选目录' };
    const writeArgs = {
      token: 't1',
      documents: { '任务卡.md': 'hi' },
      files: [{ taskId: 'task-7', relative: 'a.txt' }],
    };
    const sessionArgs = { taskId: 'task-7' };
    const deliveryArgs = { taskId: 'task-7', relative: 'a.txt', action: 'open' };
    const importArgs = { canvas: '我的画布' };
    const exportArgs = { files: [{ fileName: '图.png', base64: 'YWJj' }] };
    expect(parseHostAskRequest(wrap('taskHandoffFolder', folderArgs))).toEqual(
      wrap('taskHandoffFolder', folderArgs),
    );
    expect(parseHostAskRequest(wrap('taskHandoffWrite', writeArgs))).toEqual(
      wrap('taskHandoffWrite', writeArgs),
    );
    expect(parseHostAskRequest(wrap('taskHandoffSession', sessionArgs))).toEqual(
      wrap('taskHandoffSession', sessionArgs),
    );
    expect(parseHostAskRequest(wrap('taskDeliveryFile', deliveryArgs))).toEqual(
      wrap('taskDeliveryFile', deliveryArgs),
    );
    expect(parseHostAskRequest(wrap('canvasImport', importArgs))).toEqual(
      wrap('canvasImport', importArgs),
    );
    expect(parseHostAskRequest(wrap('canvasExportFolder', exportArgs))).toEqual(
      wrap('canvasExportFolder', exportArgs),
    );
  });

  it('请求和回包按格式读，缺东西的当没收到', () => {
    const ok = parseHostAskRequest({
      type: HOST_REQUEST_EVENT,
      pluginId: 'groups',
      requestId: 'r1',
      op: 'revealPath',
      args: 'x',
    });
    expect(ok).toEqual({
      type: HOST_REQUEST_EVENT,
      pluginId: 'groups',
      requestId: 'r1',
      op: 'revealPath',
      args: {},
    });
    expect(parseHostAskRequest({ type: 'other' })).toBeNull();
    expect(
      parseHostAskRequest({ type: HOST_REQUEST_EVENT, pluginId: '', requestId: 'r' }),
    ).toBeNull();
    expect(
      parseHostAskRequest({
        type: HOST_REQUEST_EVENT,
        pluginId: 'p',
        requestId: '',
        op: 'pickFolder',
      }),
    ).toBeNull();
    expect(
      parseHostAskRequest({ type: HOST_REQUEST_EVENT, pluginId: 'p', requestId: 'r', op: 'nope' }),
    ).toBeNull();
    expect(parseHostAskReply([])).toBeNull();
    expect(parseHostAskReply({ requestId: 'r', ok: 'yes' })).toBeNull();
    expect(parseHostAskReply({ requestId: 'r', ok: false, error: '不行' })).toEqual({
      requestId: 'r',
      ok: false,
      error: '不行',
    });
    expect(parseHostAskReply({ requestId: 'r', ok: true, result: 1 })).toEqual({
      requestId: 'r',
      ok: true,
      result: 1,
    });
  });

  it('发出请求等对得上编号的回包；办不成抛人话，超时也抛', async () => {
    const ctx = fakeCtx();
    const asked = askHost(ctx, 'pickFolder', { title: '选' });
    const sent = ctx.sent[0]!;
    expect(sent['type']).toBe(HOST_REQUEST_EVENT);
    ctx.reply({ requestId: '别的', ok: true });
    ctx.reply({ requestId: sent['requestId'], ok: true, result: { path: 'D:/a' } });
    await expect(asked).resolves.toEqual({ path: 'D:/a' });
    expect(ctx.listeners.size).toBe(0);

    const failed = askHost(ctx, 'revealPath', {});
    ctx.reply({ requestId: ctx.sent[1]!['requestId'], ok: false, error: '没给位置' });
    await expect(failed).rejects.toThrow('没给位置');
    const silent = askHost(ctx, 'revealPath', {});
    ctx.reply({ requestId: ctx.sent[2]!['requestId'], ok: false });
    await expect(silent).rejects.toThrow('没办成');

    await expect(askHost(ctx, 'pickFolder', {}, 5)).rejects.toThrow('超时');
    expect(HOST_REPLY_EVENT).toBe('host/reply');
  });
});
