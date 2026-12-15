/**
 * 风的接入层：用真实的 server/index.mjs，配假的 ctx（收发事件、ctx.fs）和假的外壳代发，
 * 看命令回执、流式事件、存稿位置、密钥不外露、卸载时写盘。
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import apply from '../server/index.mjs';
import { COMMAND_EVENT, STATE_EVENT, STREAM_EVENT } from '../src/feng/protocol.ts';
import { fengGateway, servicesFrom, type FengCtx } from '../src/feng/server.ts';
import {
  createFakeCtx,
  devModelServices,
  nodeScopedFs,
  type DevService,
  type FakeCtx,
} from './fake-feng.ts';

const SERVICE: DevService = {
  id: 'ds',
  name: 'DeepSeek',
  type: 'openai-compatible',
  baseUrl: 'https://api.example.com',
  models: ['ds-chat'],
  apiKey: 'sk-never-leak',
};

let dir: string;
let ctx: FakeCtx;
let asks: { op: string; args: Record<string, unknown> }[];
let replyText: string;
let dispose: (() => void | Promise<void>) | undefined;

function start(service: DevService = SERVICE) {
  asks = [];
  ctx = createFakeCtx({ 'model-services:service': devModelServices(service) }, nodeScopedFs());
  dispose = apply(ctx, {
    dataDir: dir,
    askHost: (op: string, args: Record<string, unknown>) => {
      asks.push({ op, args });
      const body =
        service.type === 'anthropic'
          ? {
              content: [{ type: 'text', text: replyText }],
              usage: { input_tokens: 100, output_tokens: 50 },
              stop_reason: 'end_turn',
              model: 'x',
            }
          : {
              choices: [{ message: { content: replyText }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 100, completion_tokens: 50 },
              model: 'x',
            };
      return Promise.resolve({ ok: true, status: 200, body });
    },
  });
}

let seq = 0;
function call(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const requestId = `t-${++seq}`;
  return new Promise((resolve) => {
    const stop = ctx.watch((type, payload) => {
      const state = (payload as { state?: Record<string, unknown> }).state;
      if (type === STATE_EVENT && state?.['requestId'] === requestId) {
        stop();
        resolve(state);
      }
    });
    ctx.send(COMMAND_EVENT, { op: 'novel.call', requestId, method, params });
  });
}
async function ok<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await call(method, params);
  if (r['ok'] !== true) throw new Error(JSON.stringify(r['error']));
  return r['result'] as T;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'novel-'));
  replyText = '雾很重。林舟推开门。';
});
afterEach(async () => {
  await dispose?.();
  await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
});

describe('风的接入层', () => {
  it('novel/command 进，novel/state 按 requestId 回；不认的方法和格式不对的请求都拒绝', async () => {
    start();
    const n = await ok<{ id: string }>('createNovel', { data: { title: '雾港' } });
    expect((await ok<unknown[]>('listNovels')).length).toBe(1);
    const bad = await call('constructor');
    expect(bad['ok']).toBe(false);
    const missing = await call('getNovel', { id: 'nope' });
    expect((missing['error'] as { kind: string }).kind).toBe('not_found');
    // requestId 不合规的直接不理
    const states = () => ctx.emitted.filter((e) => e.type === STATE_EVENT).length;
    const before = states();
    ctx.send(COMMAND_EVENT, { op: 'novel.call', requestId: '../../x y', method: 'listNovels' });
    ctx.send(COMMAND_EVENT, 'not an object');
    await new Promise((r) => setTimeout(r, 10));
    expect(states()).toBe(before);
    // 不认的 op 回一条错误
    const odd = await new Promise<Record<string, unknown>>((resolve) => {
      const stop = ctx.watch((type, p) => {
        const state = (p as { state?: Record<string, unknown> }).state;
        if (type === STATE_EVENT && state?.['requestId'] === 'odd-1') {
          stop();
          resolve(state);
        }
      });
      ctx.send(COMMAND_EVENT, { op: 'novel.drop', requestId: 'odd-1' });
    });
    expect(odd['ok']).toBe(false);
    expect(n.id).toBeTruthy();
  });

  it('写一场：请外壳代发，请求里没有密钥和地址，片段经 novel/event 推', async () => {
    start();
    const novel = await ok<{ id: string }>('createNovel', { data: { title: '雾港' } });
    const ch = await ok<{ id: string }>('createChapter', {
      novelId: novel.id,
      data: { title: '一' },
    });
    const scene = await ok<{ id: string }>('createScene', {
      chapterId: ch.id,
      data: { title: '开场', targetWords: 300 },
    });
    await ok('createProfile', { data: { name: '写正文', serviceId: 'ds', model: 'ds-chat' } });
    const r = await ok<{ status: string; text: string }>('generateScene', {
      sceneId: scene.id,
      requestId: 'g1',
    });
    expect(r.status).toBe('ok');
    expect(r.text).toBe(replyText);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.op).toBe('modelServicesCall');
    expect(asks[0]!.args['serviceId']).toBe('ds');
    expect(asks[0]!.args['path']).toBe('/chat/completions');
    const body = JSON.stringify(asks[0]!.args['body']);
    expect(body).not.toContain('sk-never-leak');
    expect(body).not.toContain('api.example.com');
    expect(
      ctx.emitted.some(
        (e) =>
          e.type === STREAM_EVENT &&
          (e.payload as { event: { type: string } }).event.type === 'delta',
      ),
    ).toBe(true);
    // 推给界面的东西里也没有密钥
    expect(JSON.stringify(ctx.emitted)).not.toContain('sk-never-leak');
    // 日志只走 plugin/log
    expect(ctx.emitted.some((e) => e.type === 'plugin/log')).toBe(true);
  });

  it('Anthropic 服务走 /messages，system 单独放', async () => {
    start({ ...SERVICE, id: 'cl', type: 'anthropic', apiKey: 'sk-ant-x' });
    const novel = await ok<{ id: string }>('createNovel', { data: { title: 'x' } });
    const ch = await ok<{ id: string }>('createChapter', { novelId: novel.id, data: {} });
    const scene = await ok<{ id: string }>('createScene', {
      chapterId: ch.id,
      data: { targetWords: 300 },
    });
    await ok('createProfile', { data: { name: 'c', serviceId: 'cl', model: 'claude-x' } });
    await ok('generateScene', { sceneId: scene.id, requestId: 'g2' });
    expect(asks[0]!.args['path']).toBe('/messages');
    const body = asks[0]!.args['body'] as { system?: string; messages: { role: string }[] };
    expect(typeof body.system).toBe('string');
    expect(body.messages.every((m) => m.role !== 'system')).toBe(true);
  });

  it('稿子存在数据文件夹的「写小说」下，卸载后重新装载还在', async () => {
    start();
    const novel = await ok<{ id: string }>('createNovel', { data: { title: '留得住' } });
    await dispose?.();
    expect(await readdir(join(dir, '写小说', 'novels'))).toContain(`${novel.id}.json`);
    start();
    const list = await ok<{ title: string }[]>('listNovels');
    expect(list.map((n) => n.title)).toEqual(['留得住']);
  });

  it('切段发来的大请求能收齐', async () => {
    start();
    const novel = await ok<{ id: string }>('createNovel', { data: { title: 'x' } });
    const payload = JSON.stringify({
      method: 'updateNovel',
      params: { id: novel.id, patch: { logline: '长'.repeat(50) } },
    });
    const half = Math.floor(payload.length / 2);
    const done = new Promise<Record<string, unknown>>((resolve) => {
      const stop = ctx.watch((type, p) => {
        const state = (p as { state?: Record<string, unknown> }).state;
        if (type === STATE_EVENT && state?.['requestId'] === 'big-1') {
          stop();
          resolve(state);
        }
      });
    });
    ctx.send(COMMAND_EVENT, {
      op: 'novel.part',
      requestId: 'big-1',
      index: 1,
      total: 2,
      data: payload.slice(half),
    });
    ctx.send(COMMAND_EVENT, {
      op: 'novel.part',
      requestId: 'big-1',
      index: 0,
      total: 2,
      data: payload.slice(0, half),
    });
    const state = await done;
    expect(state['ok']).toBe(true);
    expect((state['result'] as { logline: string }).logline).toBe('长'.repeat(50));
  });
});

describe('认风的模型服务清单', () => {
  it('可选服务没 inject、直接取会抛时，借 reflect 取到清单（走查 46、75）', async () => {
    const models = devModelServices(SERVICE);
    // 照基座 cordis 的上下文：清单 optional 里的服务不 inject，直接读属性就抛。
    const target: Record<string, unknown> = {
      on: () => undefined,
      emit: () => undefined,
      reflect: { get: (name: string) => (name === 'model-services:service' ? models : undefined) },
    };
    const strict = new Proxy(target, {
      get(own, prop) {
        if (typeof prop === 'symbol' || prop in own) return own[prop as string];
        throw new Error(`cannot get property "${prop}" without inject`);
      },
    });
    const gateway = fengGateway(
      strict as unknown as FengCtx,
      {},
      {
        askHost: () => Promise.resolve(null),
      },
    );
    expect((await gateway.services()).map((item) => item.id)).toEqual(['ds']);
  });

  it('模型服务插件不在：退回读设置里的 models.services', async () => {
    const strict = new Proxy(
      {
        on: () => undefined,
        emit: () => undefined,
        reflect: { get: () => undefined },
      } as Record<string, unknown>,
      {
        get(own, prop) {
          if (typeof prop === 'symbol' || prop in own) return own[prop as string];
          throw new Error(`cannot get property "${prop}" without inject`);
        },
      },
    );
    const settings = {
      all: () =>
        Promise.resolve({
          values: {
            'models.services': JSON.stringify([
              {
                id: 'local',
                name: '本机',
                type: 'openai-compatible',
                baseUrl: 'http://127.0.0.1:11434/v1',
                models: ['q'],
                secretRef: 0,
              },
            ]),
          },
        }),
    };
    const gateway = fengGateway(
      strict as unknown as FengCtx,
      { settingsService: settings },
      {
        askHost: () => Promise.resolve(null),
      },
    );
    expect((await gateway.services()).map((item) => item.id)).toEqual(['local']);
  });

  it('model-services 的 list() 回包：免密、密钥状态、坏条目', () => {
    const list = servicesFrom({
      services: [
        {
          id: 'a',
          name: 'A',
          type: 'openai-compatible',
          baseUrl: 'http://127.0.0.1:11434/v1/',
          models: ['q'],
          secretRef: 0,
          enabled: true,
        },
        {
          id: 'b',
          name: 'B',
          type: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          models: [],
          secretRef: 3,
          enabled: false,
        },
        { id: 'c', type: 'gemini' },
        { id: 'a', type: 'openai-compatible' },
      ],
      keys: { b: { state: 'unconfigured', maskedTail: '' } },
    });
    expect(list.map((s) => s.id)).toEqual(['a', 'b']);
    expect(list[0]).toMatchObject({
      keyless: true,
      keyState: 'optional',
      baseUrl: 'http://127.0.0.1:11434/v1',
    });
    expect(list[1]).toMatchObject({ keyless: false, keyState: 'unconfigured', enabled: false });
  });

  it('设置里 models.services 是 JSON 文本时也认', () => {
    const list = servicesFrom({
      services: JSON.stringify([
        {
          id: 'x',
          name: 'X',
          type: 'openai-compatible',
          baseUrl: 'https://x',
          models: [],
          secretRef: 1,
          enabled: true,
        },
      ]),
    });
    expect(list[0]!.keyState).toBe('unknown');
  });
});
