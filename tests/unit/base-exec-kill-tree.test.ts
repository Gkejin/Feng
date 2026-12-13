import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPluginResources,
  createResourceLedger,
} from '../../apps/base/src/kernel/resource-ledger';
import { createSlotService } from '../../apps/base/src/kernel/services';

const fakeCtx = { provide: () => () => undefined } as unknown as Context;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidFile(path: string): Promise<number> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    try {
      const pid = Number((await readFile(path, 'utf8')).trim());
      if (pid > 0) {
        return pid;
      }
    } catch {
      // 子进程还没写出来，继续等。
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`等不到 pid 文件：${path}`);
}

async function waitUntilDead(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  return !isAlive(pid);
}

describe('exec.run 结束整棵进程树', () => {
  let tempDir: string | undefined;
  const strayPids: number[] = [];

  afterEach(async () => {
    // 断言失败时也可能留下活着的孙进程，收尾兜底，别把孤儿留在用户机器上。
    // 直接从 pid 文件读进程号，哪怕断言在登记 strayPids 之前就失败。
    if (tempDir !== undefined) {
      for (const file of ['parent.pid', 'child.pid']) {
        try {
          const pid = Number((await readFile(join(tempDir, file), 'utf8')).trim());
          if (pid > 0) strayPids.push(pid);
        } catch {
          // 文件没写出来，说明进程没起。
        }
      }
    }
    for (const pid of strayPids) {
      if (isAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // 已经退了。
        }
      }
    }
    strayPids.length = 0;
    if (tempDir !== undefined) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function makeResources() {
    const ledger = createResourceLedger('p', () => undefined);
    const resources = createPluginResources(ledger, {
      slots: createSlotService(),
      ctx: fakeCtx,
      pluginDir: '/tmp/plugin',
      dataDir: '/tmp/plugin-data',
    });
    return { ledger, resources };
  }

  it('到点连子进程再起的孙进程一起结束，返回值照旧', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'feng-exec-kill-tree-'));
    const parentPidFile = join(tempDir, 'parent.pid');
    const childPidFile = join(tempDir, 'child.pid');
    const { resources } = makeResources();

    // detached 让孙进程另起一个控制台：Windows 上只 kill 直接子进程时它不会跟着退，
    // 这样才能验出「连进程树一起结束」和「只 kill 直接子进程」的差别；15 秒自退是兜底。
    const childScript = `require('node:fs').writeFileSync(${JSON.stringify(childPidFile)},String(process.pid));setInterval(()=>{},1000);setTimeout(()=>process.exit(0),15000)`;
    const parentScript = `const fs=require('node:fs');const cp=require('node:child_process');fs.writeFileSync(${JSON.stringify(parentPidFile)},String(process.pid));cp.spawn(process.execPath,['--eval',${JSON.stringify(childScript)}],{stdio:'ignore',detached:true});setInterval(()=>{},1000);setTimeout(()=>process.exit(0),15000);`;

    const result = await resources.exec.run(process.execPath, ['--eval', parentScript], {
      timeoutMs: 500,
    });

    expect(result.timedOut).toBe(true);
    expect(result.code).toBeNull();
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');

    const parentPid = await waitForPidFile(parentPidFile);
    const childPid = await waitForPidFile(childPidFile);
    expect(parentPid).toBeGreaterThan(0);
    expect(childPid).toBeGreaterThan(0);
    expect(childPid).not.toBe(parentPid);
    strayPids.push(parentPid, childPid);

    expect(await waitUntilDead(parentPid, 3000)).toBe(true);
    expect(await waitUntilDead(childPid, 3000)).toBe(true);
  });

  it('不超时的命令结果和原来一样', async () => {
    const { resources } = makeResources();
    const result = await resources.exec.run(process.execPath, [
      '--eval',
      "process.stdout.write('ok');process.stderr.write('warn');process.exitCode=2",
    ]);
    expect(result).toEqual({ code: 2, stdout: 'ok', stderr: 'warn', timedOut: false });
  });
});
