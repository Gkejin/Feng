/** 独立进程插件宿主：exec.run 必须能在宿主进程内真正跑起来，并在卸载时收回。 */
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginManifestLike } from '@feng/contracts';
import { createUtilityProcessHost } from './utility-process-host';

const realHostEntry = join(process.cwd(), 'plugins', 'plugin-host', 'main.ts');
const pluginDir = join(process.cwd(), 'tests', 'probes', 'exec-plugin');
const serverEntry = join(pluginDir, 'server', 'index.mjs');
const manifest: PluginManifestLike = {
  id: 'exec-probe',
  server: 'server/index.mjs',
  requires: [],
  provides: [],
};

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('独立进程插件的 exec.run', () => {
  let dataDir: string | undefined;
  const hosts: { dispose: () => Promise<void> }[] = [];

  afterEach(async () => {
    for (const h of hosts.splice(0)) {
      await h.dispose().catch(() => undefined);
    }
    if (dataDir !== undefined) {
      await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  it('拿到输出与退出码，卸载时结束没跑完的命令', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'assistant-host-exec-'));
    const events: { event: string; payload: unknown }[] = [];
    const host = createUtilityProcessHost({
      pluginId: 'exec-probe',
      pluginDir,
      serverEntry,
      dataDir,
      inject: [],
      hostEntry: realHostEntry,
      onEvent: (event, payload) => events.push({ event, payload }),
    });
    hosts.push(host);
    await host.start(manifest);
    await expect(host.invoke('invoke', { channel: 'ping' })).resolves.toMatchObject({ ok: true });

    const deadline = Date.now() + 5000;
    while (!events.some((item) => item.event === 'probe/exec-result') && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    const result = events.find((item) => item.event === 'probe/exec-result')?.payload as {
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
    };
    expect(result).toMatchObject({ code: 5, stdout: 'out', stderr: 'err', timedOut: false });

    const pidFile = join(dataDir, 'long.pid');
    let pid = 0;
    for (let i = 0; i < 60 && pid === 0; i += 1) {
      try {
        pid = Number(await readFile(pidFile, 'utf8'));
      } catch {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
    }
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(true);

    await host.dispose();
    const stopDeadline = Date.now() + 3000;
    while (alive(pid) && Date.now() < stopDeadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    expect(alive(pid)).toBe(false);
  });
});
