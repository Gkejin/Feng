import { Buffer } from 'node:buffer';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HOST_CAPABILITIES, hostPermissionOf } from '@feng/contracts';
import type { CanvasImportResult, HostAskRequest, ModelService } from '@feng/contracts';
import { handleHostRequest, safeFileName, type HostBridgeDeps } from './host-bridge';

function deps(overrides: Partial<HostBridgeDeps> = {}) {
  const replies: { pluginId: string; payload: Record<string, unknown> }[] = [];
  const written: { path: string; text: string }[] = [];
  const revealed: string[] = [];
  const analyzed: Buffer[] = [];
  const secretReveal = vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      plaintext: 'sk-明文密钥-abc123',
      providerType: 'anthropic' as const,
    }),
  );
  const fetchMock = vi.fn(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ data: [{ id: 'claude-x' }] })),
    }),
  );
  // 外壳设置里只有这一项服务：插件传的地址和密钥编号都不该用上。
  const serviceRows: Record<string, ModelService> = {
    'svc-a': {
      id: 'svc-a',
      name: '设置里的 Anthropic',
      type: 'anthropic',
      baseUrl: 'https://api.setting.example.com',
      models: ['claude-x'],
      secretRef: 2,
      enabled: true,
    },
    // 本机或局域网的免密服务：密钥编号 0，密钥库里没有这一项。
    'svc-local': {
      id: 'svc-local',
      name: '本机 Ollama',
      type: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      models: [],
      secretRef: 0,
      enabled: true,
    },
    'svc-local-claude': {
      id: 'svc-local-claude',
      name: '局域网 Anthropic 兼容',
      type: 'anthropic',
      baseUrl: 'http://192.168.1.9:8080',
      models: [],
      secretRef: 0,
      enabled: true,
    },
  };
  const modelService = vi.fn((serviceId: string) =>
    Promise.resolve(serviceRows[serviceId] ?? null),
  );
  const secretStatus = vi.fn(() =>
    Promise.resolve({ state: 'available' as const, maskedTail: 'abc123', updatedAt: 1 }),
  );
  const secretClear = vi.fn(() =>
    Promise.resolve({ ok: true as const, state: 'unconfigured' as const }),
  );
  const saveDialog = vi.fn(() => Promise.resolve<string | null>('D:/导出/群.md'));
  const base: HostBridgeDeps = {
    saveDialog,
    pickFolder: vi.fn(() => Promise.resolve('D:/资料')),
    writeText: (path, text) => {
      written.push({ path, text });
      return Promise.resolve();
    },
    reveal: (path) => {
      revealed.push(path);
    },
    reply: (pluginId, payload) => {
      replies.push({ pluginId, payload });
      return Promise.resolve();
    },
    analyzeImage: (buffer) => {
      analyzed.push(Buffer.from(buffer));
      return {
        width: 640,
        height: 480,
        color: 'blue',
        style: '柔和',
        thumbnail: 'data:image/png;base64,YWJj',
      };
    },
    canvasImport: (args: { canvas: string }) =>
      Promise.resolve({ files: [{ relative: '素材/' + args.canvas + '.png' }], skipped: [] }),
    secretStatus,
    secretClear,
    secretReveal,
    modelService,
    fetch: fetchMock as unknown as typeof fetch,
    ...overrides,
  };
  return {
    base,
    saveDialog,
    replies,
    written,
    revealed,
    analyzed,
    secretReveal,
    secretStatus,
    secretClear,
    modelService,
    fetchMock,
    canvasImport: vi.fn(() =>
      Promise.resolve({ files: [], skipped: [] } satisfies CanvasImportResult),
    ),
  };
}

function request(op: HostAskRequest['op'], args: Record<string, unknown> = {}): HostAskRequest {
  return { type: 'host/request', pluginId: 'groups', requestId: 'r1', op, args };
}

describe('本体替插件代办', () => {
  it('文件名去掉 Windows 不认的字符，什么都不剩用备用名', () => {
    expect(safeFileName('a/b:c?', '导出')).toBe('a b c');
    expect(safeFileName(' ..  ', '导出')).toBe('导出');
    expect(safeFileName('长'.repeat(80), '导出')).toHaveLength(60);
  });

  it('另存为：写进用户选的位置、选中它、回结果；点了取消回 canceled', async () => {
    const d = deps();
    await handleHostRequest(
      request('saveTextFile', { name: '群:记录', extension: '.md', text: '内容' }),
      d.base,
    );
    expect(d.saveDialog).toHaveBeenCalledWith({
      title: '存到哪里',
      defaultName: '群 记录.md',
      extensions: ['md'],
    });
    expect(d.written).toEqual([{ path: 'D:/导出/群.md', text: '内容' }]);
    expect(d.revealed).toEqual(['D:/导出/群.md']);
    expect(d.replies[0]).toEqual({
      pluginId: 'groups',
      payload: { requestId: 'r1', ok: true, result: { path: 'D:/导出/群.md' } },
    });

    const canceled = deps({ saveDialog: () => Promise.resolve(null) });
    await handleHostRequest(request('saveTextFile'), canceled.base);
    expect(canceled.replies[0]?.payload['result']).toEqual({ canceled: true });
    expect(canceled.written).toEqual([]);
  });

  it('选文件夹、在资源管理器里打开；没给位置或办不成都回错误，不让插件干等', async () => {
    const d = deps();
    await handleHostRequest(request('pickFolder'), d.base);
    expect(d.replies[0]?.payload['result']).toEqual({ path: 'D:/资料' });
    const none = deps({ pickFolder: () => Promise.resolve(null) });
    await handleHostRequest(request('pickFolder'), none.base);
    expect(none.replies[0]?.payload['result']).toEqual({ canceled: true });

    await handleHostRequest(request('revealPath', { path: 'D:/资料' }), d.base);
    expect(d.revealed).toEqual(['D:/资料']);
    await handleHostRequest(request('revealPath'), d.base);
    expect(d.replies.at(-1)?.payload).toEqual({
      requestId: 'r1',
      ok: false,
      error: '没给要打开的位置',
    });
    const broken = deps({ writeText: () => Promise.reject(new Error('磁盘满了')) });
    await handleHostRequest(request('saveTextFile', { text: 'x' }), broken.base);
    expect(broken.replies[0]?.payload['error']).toBe('磁盘满了');
  });

  it('分析图片：base64 或字节数组入参，只回普通 JSON', async () => {
    const d = deps();
    await handleHostRequest(
      request('analyzeImage', { base64: Buffer.from([1, 2, 3]).toString('base64') }),
      d.base,
    );
    expect(d.analyzed).toEqual([Buffer.from([1, 2, 3])]);
    expect(d.replies[0]).toEqual({
      pluginId: 'groups',
      payload: {
        requestId: 'r1',
        ok: true,
        result: {
          width: 640,
          height: 480,
          color: 'blue',
          style: '柔和',
          thumbnail: 'data:image/png;base64,YWJj',
        },
      },
    });

    const arr = deps();
    await handleHostRequest(request('analyzeImage', { bytes: [4, 5, 6] }), arr.base);
    expect(arr.analyzed).toEqual([Buffer.from([4, 5, 6])]);

    const prefixed = deps();
    await handleHostRequest(
      request('analyzeImage', {
        base64: 'data:image/png;base64,' + Buffer.from([7]).toString('base64'),
      }),
      prefixed.base,
    );
    expect(prefixed.analyzed).toEqual([Buffer.from([7])]);
  });

  it('图片太大、格式不对、没给数据或超时都回错误', async () => {
    const big = deps();
    await handleHostRequest(
      request('analyzeImage', { bytes: new Array(10 * 1024 * 1024 + 1) }),
      big.base,
    );
    expect(big.replies[0]?.payload['ok']).toBe(false);
    expect(String(big.replies[0]?.payload['error'])).toContain('太大');
    expect(big.analyzed).toEqual([]);

    const bad = deps();
    await handleHostRequest(request('analyzeImage', { base64: '!!!' }), bad.base);
    expect(String(bad.replies[0]?.payload['error'])).toContain('base64');

    const noData = deps();
    await handleHostRequest(request('analyzeImage'), noData.base);
    expect(String(noData.replies[0]?.payload['error'])).toContain('没给图片');

    vi.useFakeTimers();
    try {
      const slow = deps({
        analyzeImage: () =>
          new Promise(() => {
            /* 永不分析完 */
          }),
      });
      const pending = handleHostRequest(request('analyzeImage', { bytes: [1] }), slow.base);
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      expect(String(slow.replies[0]?.payload['error'])).toContain('超时');
    } finally {
      vi.useRealTimers();
    }
  });

  it('模型服务 status/clear：只按服务编号查设置里那一项，只回状态与掩码', async () => {
    const d = deps();
    await handleHostRequest(
      request('modelServicesSecret', { op: 'status', serviceId: 'svc-a' }),
      d.base,
    );
    expect(d.modelService).toHaveBeenCalledWith('svc-a');
    expect(d.secretStatus).toHaveBeenCalledWith({ secretRef: 2 });
    expect(d.replies[0]?.payload['result']).toEqual({ state: 'available', maskedTail: 'abc123' });
    expect(JSON.stringify(d.replies[0])).not.toContain('sk-明文密钥-abc123');

    await handleHostRequest(
      request('modelServicesSecret', { op: 'clear', serviceId: 'svc-a' }),
      d.base,
    );
    expect(d.secretClear).toHaveBeenCalledWith({ secretRef: 2 });
    expect(d.replies[1]?.payload['result']).toEqual({ cleared: true });
    expect(JSON.stringify(d.replies[1])).not.toContain('sk-明文密钥-abc123');
  });

  it('模型服务 test：只认设置里那项的地址和密钥编号，插件夹带的一律忽略，回包没有明文', async () => {
    const d = deps();
    await handleHostRequest(
      request('modelServicesSecret', {
        op: 'test',
        serviceId: 'svc-a',
        // 插件就算夹带这些，也不该被当成真的地址、类型和密钥编号。
        baseUrl: 'https://evil.example.com',
        secretRef: 99,
        type: 'openai-compatible',
        model: 'claude-x',
      }),
      d.base,
    );
    expect(d.modelService).toHaveBeenCalledWith('svc-a');
    expect(d.secretReveal).toHaveBeenCalledWith({ secretRef: 2 });
    expect(d.fetchMock).toHaveBeenCalledTimes(1);
    expect(d.fetchMock).toHaveBeenCalledWith(
      'https://api.setting.example.com/v1/models?limit=100',
      expect.any(Object),
    );
    expect(d.replies[0]?.payload['result']).toEqual({ ok: true, models: ['claude-x'] });
    // 明文只在内存里给 fetch 用，绝不随回包流出。
    expect(JSON.stringify(d.replies[0])).not.toContain('sk-明文密钥-abc123');
  });

  it('模型服务 test：服务商没回模型列表时，只把插件给的模型名带回去', async () => {
    const emptyFetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ data: [] })),
      }),
    );
    const d = deps({ fetch: emptyFetch as unknown as typeof fetch });
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-a', model: 'claude-x' }),
      d.base,
    );
    expect(d.replies[0]?.payload['result']).toEqual({ ok: true, models: ['claude-x'] });

    const bare = deps({ fetch: emptyFetch as unknown as typeof fetch });
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-a' }),
      bare.base,
    );
    expect(bare.replies[0]?.payload['result']).toEqual({ ok: true, models: [] });
  });

  it('模型服务 test：没密钥或解不开回人话原因，不回显密钥', async () => {
    const reveal = vi.fn(() =>
      Promise.resolve({ ok: false as const, state: 'unconfigured' as const }),
    );
    const none = deps({ secretReveal: reveal });
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-a' }),
      none.base,
    );
    expect(none.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '还没存这个服务的密钥，先存好密钥再测',
    });
    expect(reveal).toHaveBeenCalledWith({ secretRef: 2 });
    expect(JSON.stringify(none.replies[0])).not.toContain('sk-明文密钥-abc123');
    expect(none.fetchMock).not.toHaveBeenCalled();
  });

  it('模型服务 test：免密服务不取密钥、请求不带鉴权头，直接取回模型列表', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const localFetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ data: [{ id: 'llama3' }, { id: 'qwen3' }] })),
      });
    }) as unknown as typeof fetch;
    const d = deps({ fetch: localFetch });
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-local' }),
      d.base,
    );
    // 密钥库里没有编号 0 这一项，压根不去取，否则会误报「还没存密钥」。
    expect(d.secretReveal).not.toHaveBeenCalled();
    expect(d.modelService).toHaveBeenCalledWith('svc-local');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:11434/v1/models');
    expect(calls[0]?.init.headers).toEqual({});
    expect(d.replies[0]?.payload['result']).toEqual({
      ok: true,
      models: ['llama3', 'qwen3'],
    });

    // Anthropic 类型的免密服务同样不带 x-api-key，只留版本头。
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-local-claude' }),
      d.base,
    );
    expect(d.secretReveal).not.toHaveBeenCalled();
    expect(calls[1]?.url).toBe('http://192.168.1.9:8080/v1/models?limit=100');
    expect(calls[1]?.init.headers).toEqual({ 'anthropic-version': '2023-06-01' });
    expect(d.replies[1]?.payload['result']).toEqual({
      ok: true,
      models: ['llama3', 'qwen3'],
    });
  });

  it('模型服务 status/clear：免密服务不碰密钥库，也不会去清编号 0', async () => {
    const d = deps();
    await handleHostRequest(
      request('modelServicesSecret', { op: 'status', serviceId: 'svc-local' }),
      d.base,
    );
    expect(d.secretStatus).not.toHaveBeenCalled();
    expect(d.replies[0]?.payload['result']).toEqual({ state: 'unconfigured', maskedTail: null });

    await handleHostRequest(
      request('modelServicesSecret', { op: 'clear', serviceId: 'svc-local' }),
      d.base,
    );
    expect(d.secretClear).not.toHaveBeenCalled();
    expect(d.replies[1]?.payload['result']).toEqual({ cleared: true });
  });

  it('没有这项模型服务、没给编号、op 不认识都回错误，不碰密钥', async () => {
    const missing = deps();
    await handleHostRequest(
      request('modelServicesSecret', { op: 'test', serviceId: 'svc-没这项' }),
      missing.base,
    );
    expect(missing.replies[0]?.payload['ok']).toBe(false);
    expect(missing.replies[0]?.payload['error']).toBe('没有这项模型服务');
    expect(missing.secretReveal).not.toHaveBeenCalled();
    expect(missing.fetchMock).not.toHaveBeenCalled();

    const noId = deps();
    await handleHostRequest(request('modelServicesSecret', { op: 'status' }), noId.base);
    expect(noId.replies[0]?.payload['error']).toBe('没有这项模型服务');
    expect(noId.secretStatus).not.toHaveBeenCalled();

    const unknownOp = deps();
    await handleHostRequest(
      request('modelServicesSecret', { op: 'setKey', serviceId: 'svc-a' }),
      unknownOp.base,
    );
    expect(String(unknownOp.replies[0]?.payload['error'])).toContain('不认识');
    expect(unknownOp.modelService).not.toHaveBeenCalled();
  });

  it('模型服务代发：只发到设置里那项的地址和白名单接口，鉴权头由外壳补，回包没有明文', async () => {
    const openaiFetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
      }),
    );
    const serviceLookup = vi.fn((serviceId: string) =>
      Promise.resolve(
        serviceId === 'svc-b'
          ? {
              id: 'svc-b',
              name: '设置里的 OpenAI 兼容',
              type: 'openai-compatible' as const,
              baseUrl: 'https://openai.setting.example.com/v1',
              models: ['bge-m3'],
              secretRef: 3,
              enabled: true,
            }
          : null,
      ),
    );
    const openai = deps({
      modelService: serviceLookup,
      fetch: openaiFetch as unknown as typeof fetch,
    });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-b',
        path: '/embeddings',
        // 插件夹带地址、密钥编号，一律不该用上。
        baseUrl: 'https://evil.example.com',
        secretRef: 99,
        body: { model: 'bge-m3', input: ['猫在窗边'] },
      }),
      openai.base,
    );
    expect(serviceLookup).toHaveBeenCalledWith('svc-b');
    expect(openai.secretReveal).toHaveBeenCalledWith({ secretRef: 3 });
    expect(openaiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = openaiFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://openai.setting.example.com/v1/embeddings');
    expect(init.method).toBe('POST');
    // 跳转一律不跟：307/308 跨源时 x-api-key 会被明文带去第三方。
    expect(init.redirect).toBe('error');
    const headers = init.headers as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer sk-明文密钥-abc123');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'bge-m3', input: ['猫在窗边'] });
    expect(openai.replies[0]?.payload['result']).toEqual({
      ok: true,
      status: 200,
      body: { data: [{ index: 0, embedding: [0.1, 0.2] }] },
    });
    expect(JSON.stringify(openai.replies[0])).not.toContain('sk-明文密钥-abc123');

    // Anthropic 走 x-api-key 加版本头，地址仍是设置里那项。
    const anthropicFetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ content: [{ type: 'text', text: '好' }] }),
      }),
    );
    const anthropic = deps({ fetch: anthropicFetch as unknown as typeof fetch });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/messages',
        body: { model: 'claude-x', messages: [{ role: 'user', content: '在吗' }] },
      }),
      anthropic.base,
    );
    const [anthropicUrl, anthropicInit] = anthropicFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    // 设置里的 Anthropic 地址已剥掉结尾 /v1，代发时按类型补回，才打到 /v1/messages。
    expect(anthropicUrl).toBe('https://api.setting.example.com/v1/messages');
    expect(anthropicInit.redirect).toBe('error');
    const anthropicHeaders = anthropicInit.headers as Record<string, string>;
    expect(anthropicHeaders['x-api-key']).toBe('sk-明文密钥-abc123');
    expect(anthropicHeaders['anthropic-version']).toBe('2023-06-01');
    expect(JSON.stringify(anthropic.replies[0])).not.toContain('sk-明文密钥-abc123');
  });

  it('模型服务代发：白名单以外的路径、没密钥、服务商报错都回人话，不发请求', async () => {
    const offPath = deps();
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/v1/models',
        body: {},
      }),
      offPath.base,
    );
    expect(offPath.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '只许请求这三个模型接口：/embeddings、/chat/completions、/messages',
    });
    expect(offPath.secretReveal).not.toHaveBeenCalled();
    expect(offPath.fetchMock).not.toHaveBeenCalled();

    const noBody = deps();
    await handleHostRequest(
      request('modelServicesCall', { serviceId: 'svc-a', path: '/messages' }),
      noBody.base,
    );
    expect(noBody.replies[0]?.payload['result']).toEqual({ ok: false, reason: '请求内容不对' });
    expect(noBody.fetchMock).not.toHaveBeenCalled();

    const noKey = deps({
      secretReveal: () => Promise.resolve({ ok: false as const, state: 'unconfigured' as const }),
    });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/messages',
        body: { model: 'claude-x' },
      }),
      noKey.base,
    );
    expect(noKey.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '还没存这个服务的密钥，先存好密钥再试',
    });
    expect(noKey.fetchMock).not.toHaveBeenCalled();

    const broken = deps({
      fetch: (() => Promise.reject(new Error('网络断了'))) as unknown as typeof fetch,
    });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/messages',
        body: { model: 'claude-x' },
      }),
      broken.base,
    );
    expect(broken.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '连不上这个服务，检查网络或服务地址',
    });
  });

  it('模型服务代发：停用的服务不代发，不去取密钥也不发请求', async () => {
    const disabled = deps({
      modelService: () =>
        Promise.resolve({
          id: 'svc-a',
          name: '设置里停用的 Anthropic',
          type: 'anthropic' as const,
          baseUrl: 'https://api.setting.example.com',
          models: ['claude-x'],
          secretRef: 2,
          enabled: false,
        }),
    });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/messages',
        body: { model: 'claude-x' },
      }),
      disabled.base,
    );
    expect(disabled.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '这个服务停用了',
    });
    expect(disabled.secretReveal).not.toHaveBeenCalled();
    expect(disabled.fetchMock).not.toHaveBeenCalled();
  });

  it('模型服务代发：地址带查询串、锚点或不是 http/https 的一律不代发', async () => {
    const badUrls = [
      'https://api.setting.example.com?token=abc',
      'https://api.setting.example.com#片段',
      'file:///D:/设置.txt',
      'api.setting.example.com',
    ];
    for (const baseUrl of badUrls) {
      const bad = deps({
        modelService: () =>
          Promise.resolve({
            id: 'svc-a',
            name: '地址不对的 Anthropic',
            type: 'anthropic' as const,
            baseUrl,
            models: ['claude-x'],
            secretRef: 2,
            enabled: true,
          }),
      });
      await handleHostRequest(
        request('modelServicesCall', {
          serviceId: 'svc-a',
          path: '/messages',
          body: { model: 'claude-x' },
        }),
        bad.base,
      );
      expect(bad.replies[0]?.payload['result']).toEqual({
        ok: false,
        reason: '这个服务的地址不对：只许 http 或 https，不能带查询串或锚点',
      });
      expect(bad.secretReveal).not.toHaveBeenCalled();
      expect(bad.fetchMock).not.toHaveBeenCalled();
    }
  });

  it('模型服务代发：服务商要求跳转时不跟，回包和日志里没有密钥', async () => {
    // 和 Node 的 fetch 在 redirect:'error' 遇 307 时抛的一样：fetch failed 套 unexpected redirect。
    const redirectError = Object.assign(new TypeError('fetch failed'), {
      cause: new Error('unexpected redirect'),
    });
    const redirectFetch = vi.fn(() => Promise.reject(redirectError));
    const redirecting = deps({
      fetch: redirectFetch as unknown as typeof fetch,
    });
    await handleHostRequest(
      request('modelServicesCall', {
        serviceId: 'svc-a',
        path: '/messages',
        body: { model: 'claude-x' },
      }),
      redirecting.base,
    );
    const [url, init] = redirectFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.setting.example.com/v1/messages');
    expect(init.redirect).toBe('error');
    expect(redirecting.replies[0]?.payload['result']).toEqual({
      ok: false,
      reason: '服务商要求跳转，为保护密钥没跟',
    });
    expect(JSON.stringify(redirecting.replies[0])).not.toContain('sk-明文密钥-abc123');
  });

  it('模型服务代发只认声明了 host:modelServicesCall 的插件：能力名与清单权限对得上', () => {
    // 基座照清单核这一项，没写的插件在基座就被拒，本体这边收不到请求。
    expect(HOST_CAPABILITIES.modelServicesCall).toBe('modelServicesCall');
    expect(hostPermissionOf('modelServicesCall')).toBe('host:modelServicesCall');
  });
});

describe('任务资料包四项代办经 host/request', () => {
  function handoffDeps() {
    const clipboard = { writeText: vi.fn() };
    const openPath = vi.fn();
    const folder = resolve('D:/包');
    const d = deps({
      dialog: {
        showOpenDialog: vi.fn(() => Promise.resolve({ canceled: false, filePaths: [folder] })),
      },
      fs: {
        realpath: (path: string) => Promise.resolve(path),
        lstat: () => Promise.resolve({ isSymbolicLink: () => false }),
        mkdir: () => Promise.resolve(undefined),
        writeFile: () => Promise.resolve(),
        copyFile: () => Promise.resolve(),
      },
      taskSnapshot: () => Promise.resolve({ lastSessionId: '会话-1' }),
      renderRunState: vi.fn((sessionId: string) => Promise.resolve({ sessionId })),
      clipboard,
      openPath,
      showItemInFolder: vi.fn(),
      taskDeliveryValidator: (id: string) =>
        id.startsWith('t1:')
          ? Promise.resolve(resolve('D:/工作', id.slice(3)))
          : Promise.reject(new Error('文件不在清单里')),
    });
    return { ...d, clipboard, openPath };
  }

  async function pickToken(d: ReturnType<typeof handoffDeps>): Promise<string> {
    await handleHostRequest(request('taskHandoffFolder', { title: '选资料包' }), d.base);
    const result = d.replies.at(-1)?.payload['result'] as { token: string };
    return result.token;
  }

  it('选文件夹、写包：只回给请求的插件，token 绑插件编号', async () => {
    const d = handoffDeps();
    const token = await pickToken(d);
    expect(d.replies[0]).toEqual({
      pluginId: 'groups',
      payload: {
        requestId: 'r1',
        ok: true,
        result: { folder: resolve('D:/包'), token },
      },
    });
    await handleHostRequest(
      request('taskHandoffWrite', {
        token,
        documents: { '任务卡.md': '# 任务' },
        files: [{ taskId: 't1', relative: 'src/a.ts' }],
      }),
      d.base,
    );
    expect(d.replies[1]?.payload['result']).toEqual({
      folder: resolve('D:/包'),
      copied: ['src/a.ts'],
      missing: [],
    });
    expect(d.openPath).toHaveBeenCalledWith(resolve('D:/包'));
    expect(d.replies[1]?.pluginId).toBe('groups');

    const freshToken = await pickToken(d);
    const other = {
      ...request('taskHandoffWrite', { token: freshToken, documents: {}, files: [] }),
      pluginId: '别的插件',
    };
    await handleHostRequest(other, d.base);
    expect(String(d.replies.at(-1)?.payload['error'])).toContain('不是这家插件');
    expect(d.replies.at(-1)?.pluginId).toBe('别的插件');
  });

  it('文档夹带额外键、交付文件动作非法都回错误', async () => {
    const d = handoffDeps();
    const token = await pickToken(d);
    await handleHostRequest(
      request('taskHandoffWrite', { token, documents: { '额外.md': 'x' }, files: [] }),
      d.base,
    );
    expect(String(d.replies.at(-1)?.payload['error'])).toContain('不认识');
    await handleHostRequest(
      request('taskDeliveryFile', { taskId: 't1', relative: 'src/a.ts', action: 'drag' }),
      d.base,
    );
    expect(String(d.replies.at(-1)?.payload['error'])).toContain('不认识');
  });

  it('读会话按任务编号取会话，交付文件只走 open/reveal/copyPath', async () => {
    const d = handoffDeps();
    await handleHostRequest(request('taskHandoffSession', { taskId: 't1' }), d.base);
    expect(d.replies[0]?.payload['result']).toEqual({ run: { sessionId: '会话-1' } });
    await handleHostRequest(
      request('taskDeliveryFile', { taskId: 't1', relative: 'src/a.ts', action: 'copyPath' }),
      d.base,
    );
    expect(d.replies[1]?.payload['result']).toEqual({ ok: true });
    expect(d.clipboard.writeText).toHaveBeenCalledWith(resolve('D:/工作', 'src/a.ts'));
    await handleHostRequest(
      request('taskDeliveryFile', { taskId: 't2', relative: 'src/a.ts', action: 'open' }),
      d.base,
    );
    expect(d.replies[2]?.payload['result']).toEqual({ ok: false, reason: '文件不在清单里' });
  });

  it('画布导入：把画布名交给注入的实现，原样回结果；取消也照回', async () => {
    const d = deps();
    const result: CanvasImportResult = {
      files: [{ relative: '素材/1700000000000-图.png', width: 640, height: 480 }],
      skipped: [{ name: '大图.png', reason: '单张超过 50 MB' }],
    };
    d.base.canvasImport = vi.fn(() => Promise.resolve(result));
    await handleHostRequest(request('canvasImport', { canvas: '我的画布' }), d.base);
    expect(d.base.canvasImport).toHaveBeenCalledWith({ canvas: '我的画布' });
    expect(d.replies[0]?.payload['result']).toEqual(result);

    d.base.canvasImport = vi.fn(() => Promise.resolve({ canceled: true as const }));
    await handleHostRequest(request('canvasImport', { canvas: '别的画布' }), d.base);
    expect(d.replies[1]?.payload['result']).toEqual({ canceled: true });
  });

  it('画布导入没接上时回错误，不让插件一直等', async () => {
    const d = deps();
    delete d.base.canvasImport;
    await handleHostRequest(request('canvasImport', { canvas: '我的画布' }), d.base);
    expect(String(d.replies[0]?.payload['error'])).toContain('画布导入');
  });

  it('画布导出：把文件列表交给注入的实现，原样回结果；取消也照回', async () => {
    const d = deps();
    const result = {
      folder: 'D:/导出',
      written: ['a.png'],
      failed: [{ fileName: 'b.gif', reason: '只认 png/jpg/jpeg/webp 图片' }],
    };
    d.base.canvasExport = vi.fn(() => Promise.resolve(result));
    const files = [{ fileName: 'a.png', base64: 'YWJj' }];
    await handleHostRequest(request('canvasExportFolder', { files }), d.base);
    expect(d.base.canvasExport).toHaveBeenCalledWith({ files });
    expect(d.replies[0]?.payload['result']).toEqual(result);

    d.base.canvasExport = vi.fn(() => Promise.resolve({ canceled: true as const }));
    await handleHostRequest(request('canvasExportFolder', { files }), d.base);
    expect(d.replies[1]?.payload['result']).toEqual({ canceled: true });
  });

  it('画布导出没接上时回错误，不让插件一直等', async () => {
    const d = deps();
    delete d.base.canvasExport;
    await handleHostRequest(request('canvasExportFolder', { files: [] }), d.base);
    expect(String(d.replies[0]?.payload['error'])).toContain('画布导出');
  });
});
