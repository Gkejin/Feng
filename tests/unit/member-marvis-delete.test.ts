/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const corePromise = import('../../plugins/member-marvis/index.mjs');
const driverPromise = import('../../plugins/member-marvis/fake-driver.mjs');
const sessionsPromise = import('../../plugins/member-marvis/sessions.mjs');

function makeCtx() {
  const handlers = new Map<string, ((payload: any) => unknown)[]>();
  return {
    handlers,
    on(type: string, fn: (payload: any) => unknown) {
      const list = handlers.get(type) ?? [];
      list.push(fn);
      handlers.set(type, list);
      return () => {
        handlers.set(
          type,
          list.filter((item) => item !== fn),
        );
      };
    },
    emit: () => undefined,
    async fire(type: string, payload: any) {
      for (const fn of [...(handlers.get(type) ?? [])]) await fn(payload);
    },
  };
}

async function makeService(dataDir: string, driver: any) {
  const core = await corePromise;
  const ctx = makeCtx();
  const provided: Record<string, unknown> = {};
  const service = (core.createMarvisService as any)({
    driver,
    settings: { values: {} },
    emit: () => undefined,
    dataDir,
    ctx,
    resources: {
      dataDir,
      provide(name: string, value: unknown) {
        provided[name] = value;
        return () => {
          delete provided[name];
        };
      },
    },
    pollMs: 0,
    pollAttempts: 2,
  });
  return { service, ctx, provided };
}

async function promptOnce(service: any, sessionId: string) {
  await service.handleAcpCommand({ op: 'start', memberId: 'marvis', sessionId, taskId: 't1' });
  return service.handleAcpCommand({
    op: 'prompt',
    memberId: 'marvis',
    sessionId,
    taskId: 't1',
    text: '整理交接记录',
  });
}

describe('member-marvis 对话号落盘与删除', () => {
  it('对话号写进插件数据目录，重建 store 后读得回来', async () => {
    const { createMarvisSessionStore } = await sessionsPromise;
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-marvis-delete-'));
    try {
      const store = createMarvisSessionStore(dataDir);
      store.add('g1', 'conv_1');
      store.add('g1', 'conv_2');
      expect(readFileSync(join(dataDir, 'sessions.json'), 'utf8')).toContain('conv_2');
      expect(createMarvisSessionStore(dataDir).idsFor('g1')).toEqual(['conv_1', 'conv_2']);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('派活拿到对话号就落盘，群会话删了调 Marvis 自己的删除并划掉记录', async () => {
    const { createMarvisSessionStore } = await sessionsPromise;
    const driver = (await driverPromise).createFakeMarvisDriver();
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-marvis-delete-'));
    let service: any;
    let ctx: any;
    try {
      ({ service, ctx } = await makeService(dataDir, driver));
      await promptOnce(service, 'g2');
      const convId = createMarvisSessionStore(dataDir).idsFor('g2')[0] ?? '';
      expect(convId).toBe('conv_fake_1');
      expect(createMarvisSessionStore(dataDir).idsFor('g2')).toEqual([convId]);

      await ctx.fire('groups/session-deleted', {
        type: 'groups/session-deleted',
        pluginId: 'groups',
        sessionId: 'g2',
        memberIds: ['marvis'],
      });
      expect(driver.deleted).toContain(convId);
      expect(createMarvisSessionStore(dataDir).idsFor('g2')).toEqual([]);
    } finally {
      await service?.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('侧栏显示这条对话正在跑时不删，结果里写清原因', async () => {
    const { createMarvisSessionStore } = await sessionsPromise;
    const driver = (await driverPromise).createFakeMarvisDriver();
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-marvis-delete-'));
    let service: any;
    try {
      ({ service } = await makeService(dataDir, driver));
      const created = await driver.createConversation('还在跑');
      const convId = created.sessionId!;
      driver.conversations.get(convId)!.status = 'in_progress';
      createMarvisSessionStore(dataDir).add('g3', convId);

      const results = await service.deleteSessions([{ sessionId: 'g3' }]);
      expect(results).toEqual([{ id: 'g3', ok: false, error: expect.stringContaining('正在跑') }]);
      expect(driver.deleted).not.toContain(convId);
      expect(createMarvisSessionStore(dataDir).idsFor('g3')).toEqual([convId]);
    } finally {
      await service?.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('直接给 Marvis 对话号也能删，并把它从所属群会话记录里划掉', async () => {
    const { createMarvisSessionStore } = await sessionsPromise;
    const driver = (await driverPromise).createFakeMarvisDriver();
    const dataDir = mkdtempSync(join(tmpdir(), 'feng-marvis-delete-'));
    let service: any;
    try {
      ({ service } = await makeService(dataDir, driver));
      const created = await driver.createConversation('按号删');
      const convId = created.sessionId!;
      createMarvisSessionStore(dataDir).add('g4', convId);

      const results = await service.deleteSessions([{ conversationId: convId }]);
      expect(results).toEqual([{ id: convId, ok: true, error: '' }]);
      expect(driver.deleted).toContain(convId);
      expect(createMarvisSessionStore(dataDir).idsFor('g4')).toEqual([]);
    } finally {
      await service?.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
