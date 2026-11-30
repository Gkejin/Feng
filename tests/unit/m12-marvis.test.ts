/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { SETTING_DEFINITIONS } from '../../packages/contracts/src/index';

const connectionPromise = import('../../plugins/member-marvis/connection.mjs');
const realDriverPromise = import('../../plugins/member-marvis/driver.mjs');
const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const corePromise = import('../../plugins/member-marvis/index.mjs');
const concurrencyPromise = import('../../plugins/dispatch/concurrency.mjs');

interface Event {
  event: string;
  payload: any;
}

function makeService(values: Record<string, unknown> = {}) {
  const events: Event[] = [];
  return Promise.all([driverPromise, corePromise]).then(([driverModule, coreModule]) => {
    const driver = (driverModule.createFakeMarvisDriver as any)();
    const service = (coreModule.createMarvisService as any)({
      driver,
      settings: { values },
      emit(event: string, payload: any) {
        events.push({ event, payload });
      },
      pollMs: 0,
      pollAttempts: 2,
    });
    return { events, driver, service };
  });
}

function scopedFs(root: string) {
  return createPluginCapabilities('member-marvis', {
    pluginDir: root,
    dataDir: root,
    readonlyAllow: [root],
  }).fs();
}

let awaitDriver: any;
let awaitCore: any;

describe('M12 Marvis 专用成员', () => {
  it('七操作驱动接口固定，假驱动只实现这七个动作', async () => {
    awaitDriver = await driverPromise;
    awaitCore = await corePromise;
    const fake = awaitDriver.createFakeMarvisDriver();
    expect([...awaitCore.MARVIS_DRIVER_OPERATIONS]).toEqual([
      'connect',
      'createConversation',
      'listConversations',
      'getReply',
      'stop',
      'listPendingCards',
      'clickCard',
    ]);
    for (const op of awaitCore.MARVIS_DRIVER_OPERATIONS) {
      expect(typeof fake[op]).toBe('function');
    }
  });

  it('端口通、端口不通无进程、端口不通有用户进程三种场景按约定处理', async () => {
    const { resolveMarvisConnection, MARVIS_SILENT_ARGS, USER_MARVIS_MESSAGE } =
      await connectionPromise;
    expect(await resolveMarvisConnection({ portUp: true, hasProcess: true })).toEqual({
      action: 'reuse',
      launched: false,
    });

    const launches: string[][] = [];
    let waitCalled = 0;
    expect(
      await resolveMarvisConnection({
        portUp: false,
        hasProcess: false,
        launch: (args) => {
          launches.push([...args]);
        },
        waitForPort: () => {
          waitCalled += 1;
          return true;
        },
      }),
    ).toEqual({ action: 'launched', launched: true });
    expect(launches).toEqual([[...MARVIS_SILENT_ARGS]]);
    expect(waitCalled).toBe(1);

    await expect(
      resolveMarvisConnection({
        portUp: false,
        hasProcess: true,
        launch: () => {
          throw new Error('不应启动');
        },
      }),
    ).rejects.toThrow(USER_MARVIS_MESSAGE);
  });

  it('找 Marvis.exe 时指定路径优先', async () => {
    const { findMarvisExe } = await connectionPromise;
    await expect(findMarvisExe('/given/Marvis.exe', '/install/dir')).resolves.toBe(
      '/given/Marvis.exe',
    );
  });

  it('安装目录里按数字版本号选择最新的 Marvis.exe', async () => {
    const { findMarvisExe } = await connectionPromise;
    const installDir = mkdtempSync(join(tmpdir(), 'marvis-install-'));
    try {
      for (const version of ['1.2.0', '1.10.0']) {
        const versionDir = join(installDir, version);
        mkdirSync(versionDir);
        writeFileSync(join(versionDir, 'Marvis.exe'), '');
      }
      await expect(findMarvisExe(null, installDir, scopedFs(installDir))).resolves.toBe(
        join(installDir, '1.10.0', 'Marvis.exe'),
      );
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it('安装目录里没有版本文件夹时返回 null', async () => {
    const { findMarvisExe } = await connectionPromise;
    const installDir = mkdtempSync(join(tmpdir(), 'marvis-empty-install-'));
    try {
      await expect(findMarvisExe(null, installDir, scopedFs(installDir))).resolves.toBeNull();
    } finally {
      rmSync(installDir, { recursive: true, force: true });
    }
  });

  it('真驱动新建对话时等编辑器并在发送后认领新对话编号', async () => {
    const { createMarvisDriver } = await realDriverPromise;
    const state = {
      clicked: false,
      editorPolls: 0,
      filled: false,
      sendPolls: 0,
      sent: false,
      emptyPolls: 0,
      freshPolls: 0,
    };
    class FakeWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;

      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }

      send(raw: string) {
        const message = JSON.parse(raw) as {
          id: number;
          method: string;
          params?: { expression?: string };
        };
        const expression = String(message.params?.expression ?? '');
        let value: unknown;
        if (message.method === 'Emulation.setFocusEmulationEnabled') {
          value = {};
        } else if (expression.includes('keyOf(e)).filter(Boolean)')) {
          value = ['conv_old'];
        } else if (expression.includes('sidebar_new_chat_btn')) {
          state.clicked = true;
          value = '';
        } else if (expression.includes('!!document.querySelector')) {
          state.editorPolls += 1;
          value = state.editorPolls >= 2;
        } else if (expression.includes('activeItem(); return active ? keyOf(active)')) {
          value = '';
        } else if (expression.includes('writeEditor(ed,')) {
          state.filled = true;
          value = '';
        } else if (expression.includes('semi-aiChatInput-footer-action-button')) {
          state.sendPolls += 1;
          if (state.sendPolls >= 2) {
            state.sent = true;
            value = true;
          } else {
            value = false;
          }
        } else if (expression.includes('return !String(value).trim();')) {
          state.emptyPolls += 1;
          value = false;
        } else if (expression.includes('sessionId: keyOf(e)') && expression.includes('active:')) {
          state.freshPolls += 1;
          value =
            state.freshPolls >= 2
              ? [
                  { sessionId: 'conv_old', active: false },
                  { sessionId: 'conv_new', active: true },
                ]
              : [{ sessionId: 'conv_old', active: true }];
        }
        setTimeout(() => {
          this.onmessage?.({
            data: JSON.stringify({ id: message.id, result: { result: { value } } }),
          });
        }, 0);
      }

      close() {
        this.onclose?.();
      }
    }
    const fakeFetch = ((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            String(url).endsWith('/json/list')
              ? [
                  {
                    type: 'page',
                    url: 'https://marvis.example/',
                    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/test',
                  },
                ]
              : {},
          ),
      })) as unknown as typeof fetch;
    const driver = createMarvisDriver({
      fetch: fakeFetch,
      WebSocket: FakeWebSocket as unknown as typeof WebSocket,
    });
    try {
      await expect(driver.createConversation('只回复两个字：收到')).resolves.toEqual({
        sessionId: 'conv_new',
      });
      expect(state.clicked).toBe(true);
      expect(state.editorPolls).toBe(2);
      expect(state.filled).toBe(true);
      expect(state.sendPolls).toBe(2);
      expect(state.sent).toBe(true);
      expect(state.emptyPolls).toBe(1);
      expect(state.freshPolls).toBe(2);
    } finally {
      await driver.dispose?.();
    }
  });

  it('发一件活，读侧栏编号和状态，取回回复', async () => {
    awaitDriver = await driverPromise;
    awaitCore = await corePromise;
    const { events, service } = await makeService();
    const result = await service.handleAcpCommand({
      op: 'start',
      memberId: 'marvis',
      sessionId: 'm1',
      taskId: 't1',
    });
    expect(result.ok).toBe(true);
    const answer = await service.handleAcpCommand({
      op: 'prompt',
      memberId: 'marvis',
      sessionId: 'm1',
      taskId: 't1',
      text: '整理交接记录',
    });
    expect(answer.reply).toBe('Marvis 已完成：整理交接记录');
    const stateRows = events.filter((item) => item.event === 'acp/state');
    expect(stateRows.length).toBeGreaterThan(0);
    expect(stateRows[0]?.payload.memberId).toBe('marvis');
    expect(stateRows[0]?.payload.status).toBe('running');
    expect(stateRows.at(-1)?.payload.status).toBe('closed');
    expect(stateRows.some((item) => item.payload.sessionId === answer.sessionId)).toBe(true);
    expect(events.some((item) => item.event === 'member/attention')).toBe(true);
  });

  it('确认卡批准点确认、拒绝点取消，审计各一条', async () => {
    awaitDriver = await driverPromise;
    awaitCore = await corePromise;
    for (const [text, allowed, choice] of [
      ['确认-批准', true, 'confirm'],
      ['确认-拒绝', false, 'cancel'],
    ] as const) {
      const { events, driver, service } = await makeService();
      await service.handleAcpCommand({
        op: 'start',
        memberId: 'marvis',
        sessionId: text,
        taskId: text,
      });
      const answer = await service.handleAcpCommand({
        op: 'prompt',
        memberId: 'marvis',
        sessionId: text,
        taskId: text,
        text,
      });
      expect(answer.approvalCards).toHaveLength(1);
      const card = answer.approvalCards[0];
      expect(card.type).toBe('marvis_confirm');
      expect(card.command).toContain('选项：1. 确认；2. 取消');
      expect(card.cardText).toContain('这条改动要现在执行吗');
      const enqueue = events.find((item) => item.event === 'approvals/command');
      expect(enqueue?.payload.op).toBe('enqueue');
      expect(enqueue?.payload.card.type).toBe('marvis_confirm');

      const result = await service.handleApprovalDecision({
        approvalId: card.approvalId,
        taskId: text,
        allowed,
      });
      expect(result).toMatchObject({ handled: true, choice });
      const conversationId = [...(driver.conversations.keys() as Iterable<string>)][0];
      expect(driver.clicks).toEqual([{ sessionId: conversationId, cardId: 'ask-1', choice }]);
      const audits = events.filter(
        (item) => item.event === 'audit/entry' && item.payload.actor === 'member-marvis',
      );
      expect(audits).toHaveLength(1);
      expect(audits[0]?.payload.payload.choice).toBe(choice);
      expect(audits[0]?.payload.payload.cardId).toBe('ask-1');
    }
  });

  it('并发上限 2 时第三件活被挡下，关掉一件后可以补派', async () => {
    awaitDriver = await driverPromise;
    awaitCore = await corePromise;
    const { events, service } = await makeService({ 'concurrency.marvis': 2 });
    await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 's1' });
    await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 's2' });
    await expect(
      service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 's3' }),
    ).rejects.toThrow('Marvis已经有 2 个会话在跑');
    const notice = events.find((item) => item.event === 'dispatch/notice');
    expect(notice?.payload.message).toBe(
      'Marvis已经有 2 个会话在跑，等其中一个结束再派，或者到设置里调高上限。',
    );
    await service.handleAcpCommand({ op: 'close', memberId: 'marvis', sessionId: 's1' });
    await expect(
      service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId: 's3' }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('Marvis 注册进成员注册表，设置与派活并发键都落上 marvis', async () => {
    awaitCore = await corePromise;
    const { CONCURRENCY_KEYS } = await concurrencyPromise;
    expect(CONCURRENCY_KEYS['marvis']).toBe('concurrency.marvis');
    const definition = SETTING_DEFINITIONS.find((item) => item.key === 'concurrency.marvis');
    expect(definition?.group).toBe('成员');
    expect(definition?.defaultValue).toBe(2);

    const registered: string[] = [];
    awaitCore.registerMarvisMember({
      register(id: string) {
        registered.push(id);
      },
    });
    expect(registered).toEqual(['marvis']);
  });
});
