import { Buffer } from 'node:buffer';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWLEDGE_EMBEDDING_SETTING_KEY, MODEL_SERVICES_SETTING_KEY } from '@feng/contracts';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';

const pluginUrl = new URL('../../plugins/knowledge/server/index.mjs', import.meta.url).href;
const { default: applyKnowledge } = (await import(pluginUrl)) as {
  default: (ctx: unknown, resources: unknown) => () => void;
};

interface SearchResult {
  readonly passages: unknown[];
  readonly semantic: { readonly state: string; readonly reason?: string };
}

interface KnowledgeService {
  search(directory: string, question: string, limit?: number): Promise<SearchResult>;
}

interface FsStats {
  binReads: number;
  binWrites: number;
}

interface FetchStats {
  indexRequests: number;
}

const originalFetch = globalThis.fetch;
const tempDirs: string[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFs(caps: ReturnType<typeof createPluginCapabilities>, stats: FsStats) {
  return (scope?: {
    readonly allow?: readonly string[];
    readonly readonlyAllow?: readonly string[];
  }) => {
    const scoped = caps.fs(scope);
    return {
      ...scoped,
      readBytes: (...args: Parameters<typeof scoped.readBytes>) => {
        if (String(args[0]).includes('.bin')) stats.binReads += 1;
        return scoped.readBytes(...args);
      },
      writeBytes: async (...args: Parameters<typeof scoped.writeBytes>) => {
        if (String(args[0]).includes('.bin')) stats.binWrites += 1;
        await scoped.writeBytes(...args);
      },
    };
  };
}

function embeddingFetch(stats: FetchStats): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    expect(url).toBe('https://embed.example.com/v1/embeddings');
    const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    const rawInput =
      typeof body === 'object' && body !== null && 'input' in body ? body.input : undefined;
    const texts = Array.isArray(rawInput)
      ? rawInput.filter((item): item is string => typeof item === 'string')
      : typeof rawInput === 'string'
        ? [rawInput]
        : [];
    if (texts.some((text) => text.includes('索引段落'))) stats.indexRequests += 1;
    const data = texts.map((text, index) => ({
      index,
      embedding: [
        text.includes('猫') ? 1 : 0,
        text.includes('狗') ? 1 : 0,
        text.includes('索引段落') ? 1 : 2,
      ],
    }));
    return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
  };
}

function applyPlugin(
  knowledgeDir: string,
  dataDir: string,
  stats: FsStats,
): { dispose: () => void; service: KnowledgeService } {
  const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
  let service: KnowledgeService | undefined;
  const dispose = applyKnowledge(
    {
      fs: makeFs(caps, stats),
      on: () => () => undefined,
      emit: () => undefined,
      'settings:service': {
        all: () => ({
          values: {
            'knowledge.directory': knowledgeDir,
            [MODEL_SERVICES_SETTING_KEY]: JSON.stringify([
              {
                id: 'embed',
                type: 'openai-compatible',
                name: '测试嵌入',
                baseUrl: 'https://embed.example.com/v1',
                secretRef: 1,
                enabled: true,
                models: ['bge-m3'],
              },
            ]),
            [KNOWLEDGE_EMBEDDING_SETTING_KEY]: 'embed/bge-m3',
          },
        }),
      },
      'butler:secret': {
        reveal: () => ({ ok: true, plaintext: 'test-key' }),
      },
      'model-services:service': {
        list: () => ({
          services: [],
          problems: [],
          keys: {},
          butlerModel: '',
          fengModel: '',
          knowledgeModel: '',
        }),
      },
    },
    {
      dataDir,
      knowledgeIndexFile: join(dataDir, 'no-such-knowledge-index.sqlite'),
      provide: (name: string, value: unknown) => {
        if (name === 'service') service = value as KnowledgeService;
        return { dispose: () => undefined };
      },
    },
  );
  if (service === undefined) throw new Error('资料库插件没有提供服务');
  return { dispose, service };
}

async function waitReady(service: KnowledgeService, knowledgeDir: string): Promise<SearchResult> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const result = await service.search(knowledgeDir, '查询猫咪', 5);
    if (result.semantic.state === 'ready') return result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('按意思找的索引没有算完');
}

function vectorBinaryPath(dataDir: string): string {
  const dir = join(dataDir, '知识索引');
  const name = readdirSync(dir).find(
    (item) => item.startsWith('按意思找-') && item.endsWith('.bin'),
  );
  if (name === undefined) throw new Error('没有写出按意思找的向量文件');
  return join(dir, name);
}

describe('按意思找的向量文件按二进制读写', () => {
  it('Float32Array 写进去再读回来逐字节相同', async () => {
    const dataDir = makeTempDir('knowledge-vector-binary-');
    const caps = createPluginCapabilities('knowledge', { pluginDir: dataDir, dataDir });
    const fs = caps.fs();
    const vectors = new Float32Array([1.5, -2.25, 0.125, 1024.5]);
    const bytes = new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength);
    const path = join(dataDir, '按意思找-test.bin');

    await fs.writeBytes(path, bytes);
    const readBack = await fs.readBytes(path);

    expect(Buffer.from(readBack).equals(Buffer.from(bytes))).toBe(true);
  });

  it('插件重载后 loadIndex 读回旧向量，不重算', async () => {
    const knowledgeDir = makeTempDir('knowledge-vector-notes-');
    const dataDir = makeTempDir('knowledge-vector-data-');
    writeFileSync(
      join(knowledgeDir, '笔记.md'),
      '# 笔记\n\n索引段落：猫在窗边。\n\n索引段落：狗在院子里跑。\n',
    );

    const firstStats: FsStats = { binReads: 0, binWrites: 0 };
    const firstRequests: FetchStats = { indexRequests: 0 };
    globalThis.fetch = embeddingFetch(firstRequests);
    const first = applyPlugin(knowledgeDir, dataDir, firstStats);
    try {
      const result = await waitReady(first.service, knowledgeDir);
      expect(result.semantic.state).toBe('ready');
      expect(firstRequests.indexRequests).toBeGreaterThan(0);
      expect(firstStats.binWrites).toBeGreaterThan(0);
    } finally {
      first.dispose();
    }

    const path = vectorBinaryPath(dataDir);
    const before = readFileSync(path);
    expect(before.byteLength % 4).toBe(0);

    const secondStats: FsStats = { binReads: 0, binWrites: 0 };
    const secondRequests: FetchStats = { indexRequests: 0 };
    globalThis.fetch = embeddingFetch(secondRequests);
    const second = applyPlugin(knowledgeDir, dataDir, secondStats);
    try {
      const result = await waitReady(second.service, knowledgeDir);
      expect(result.semantic.state).toBe('ready');
      expect(secondRequests.indexRequests).toBe(0);
      expect(secondStats.binReads).toBeGreaterThan(0);
      expect(secondStats.binWrites).toBe(0);
      expect(readFileSync(path).equals(before)).toBe(true);
    } finally {
      second.dispose();
    }
  });
});
