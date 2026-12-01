import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHotReloader } from './hmr';

let pluginsDir: string;
let serverFile: string;

beforeAll(async () => {
  pluginsDir = await mkdtemp(join(tmpdir(), 'assistant-hmr-'));
  await mkdir(join(pluginsDir, 'sample-panel', 'server'), { recursive: true });
  serverFile = join(pluginsDir, 'sample-panel', 'server', 'index.mjs');
  await writeFile(serverFile, 'export default function apply() {}\n');
});

afterAll(async () => {
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('createHotReloader', () => {
  it('插件文件变更后 2 秒内回报插件 id 与文件路径', async () => {
    const onChange = vi.fn();
    const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
    await reloader.ready;
    const startPid = process.pid;

    await writeFile(serverFile, 'export default function apply() { return 1; }\n');

    await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 10_000 });
    expect(onChange.mock.calls[0]?.[0]).toBe('sample-panel');
    expect(onChange.mock.calls[0]?.[1]).toContain('index.mjs');
    expect(onChange.mock.calls[0]?.[2]).toBe('server');
    expect(process.pid).toBe(startPid);

    await reloader.close();
  });

  it('关闭后不再回报变更', async () => {
    const onChange = vi.fn();
    const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
    await reloader.ready;
    await reloader.close();

    await writeFile(serverFile, 'export default function apply() { return 2; }\n');
    await new Promise<void>((resolve) => setTimeout(resolve, 300));

    expect(onChange).not.toHaveBeenCalled();
    await reloader.close();
  });
});

it('客户端目录的文件变动也会回报', async () => {
  const clientDir = join(pluginsDir, 'sample-panel', 'client');
  await mkdir(clientDir, { recursive: true });
  const probe = join(clientDir, 'panel.json');
  const onChange = vi.fn();
  const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
  await reloader.ready;

  await writeFile(probe, '{"text":"变化"}\n');
  await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 10_000 });
  expect(onChange.mock.calls[0]?.[0]).toBe('sample-panel');
  expect(onChange.mock.calls[0]?.[1]).toBe('client/panel.json');
  expect(onChange.mock.calls[0]?.[2]).toBe('client');

  await reloader.close();
});

it('插件运行日志的写入不触发热重载', async () => {
  const logFile = join(pluginsDir, 'sample-panel', 'panel.log');
  const onChange = vi.fn();
  const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
  await reloader.ready;

  await writeFile(logFile, 'ready port=1\n');
  await new Promise<void>((resolve) => setTimeout(resolve, 400));
  await writeFile(logFile, 'ready port=1\ntick\n');
  await new Promise<void>((resolve) => setTimeout(resolve, 400));
  expect(onChange).not.toHaveBeenCalled();

  await rm(logFile, { force: true });
  await reloader.close();
});

it('dist 下的运行产物变动也会回报', async () => {
  const distDir = join(pluginsDir, 'sample-panel', 'dist', 'server');
  await mkdir(distDir, { recursive: true });
  const artifact = join(distDir, 'index.js');
  const onChange = vi.fn();
  const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
  await reloader.ready;

  await writeFile(artifact, 'export const version = 2;\n');
  await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 10_000 });
  expect(onChange.mock.calls[0]?.[1]).toBe('dist/server/index.js');
  expect(onChange.mock.calls[0]?.[2]).toBe('server');

  await reloader.close();
});

it('插件依赖目录里的改动不看：node_modules 底下的 server 文件不触发热重载', async () => {
  const dep = join(pluginsDir, 'sample-panel', 'node_modules', 'some-lib', 'server');
  await mkdir(dep, { recursive: true });
  const onChange = vi.fn();
  const reloader = createHotReloader({ pluginsDir, onPluginChanged: onChange });
  await reloader.ready;

  await writeFile(join(dep, 'index.mjs'), 'export {};\n');
  await new Promise<void>((resolve) => setTimeout(resolve, 400));
  expect(onChange).not.toHaveBeenCalled();

  await reloader.close();
});
