// 覆盖：plugins/member-feng apps/风
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, test } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 打出来的包里风执行器跑得起来：风成员的 ACP 端起风用的就是包里的 apps/风/src/cli.ts，
 * 由应用自己的 exe 按 Node 跑；家在数据文件夹里，第一次打开补上随包默认。
 * 2026-11-28 查到包里只有 apps/风/package.json，风的源码和 MCP、QuickJS、typescript 都没带，风成员一派活就起不来。
 * 只在产物上跑：源码态的风从仓库跑，验不出包里漏带了什么。
 */
const productExe = process.env['FENG_E2E_EXE'];

test('打出来的包里风执行器能起：家在数据文件夹、补了默认设置，自检每项都过', async () => {
  test.skip(productExe === undefined, '只在产物上跑：源码态的风从仓库跑');
  const { electronApp, dataDir } = await launchApp({ fengHome: 'app' });
  let home: string | undefined;
  try {
    home = await electronApp.evaluate(() => process.env['FENG_HOME']);
  } finally {
    await electronApp.close();
  }
  expect(home, '打包后应用要把风的家指到数据文件夹里').toBe(join(dataDir!, '风'));
  for (const file of ['设置.json', '系统提示词.json', 'MCP服务器.json']) {
    expect(existsSync(join(home!, file)), `风的家里该补上随包的 ${file}`).toBe(true);
  }

  // 照风成员插件起风的样子：应用自己的 exe、按 Node 跑、入口是包里的 cli.ts。
  const cli = join(dirname(productExe!), 'resources', 'app.asar', 'apps', '风', 'src', 'cli.ts');
  const run = spawnSync(productExe!, [cli, '--self-check'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FENG_HOME: home! },
    encoding: 'utf8',
    timeout: 120_000,
  });
  expect(run.status, `风的自检没过：\n${run.stdout}\n${run.stderr}`).toBe(0);
  const last = JSON.parse(run.stdout.trim().split(/\r?\n/u).at(-1)!) as {
    type: string;
    ok: boolean;
  };
  expect(last).toMatchObject({ type: 'self_check', ok: true });

  // 派活起的是风成员的 ACP 端（包里的 plugins/member-feng/agent/acp-agent.mjs）：握手、开对话都要答得上，不调模型。
  const agent = join(
    dirname(productExe!),
    'resources',
    'app.asar',
    'plugins',
    'member-feng',
    'agent',
    'acp-agent.mjs',
  );
  const child = spawn(productExe!, [agent], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FENG_HOME: home! },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => (stderr += chunk));
  const answers: { id: number; result?: Record<string, unknown> }[] = [];
  const lines = createInterface({ input: child.stdout });
  const answered = new Promise<void>((resolve) => {
    lines.on('line', (line) => {
      answers.push(JSON.parse(line) as { id: number; result?: Record<string, unknown> });
      if (answers.length === 2) resolve();
    });
  });
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })}\n` +
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: dataDir!, mcpServers: [] } })}\n`,
  );
  try {
    await Promise.race([
      answered,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`ACP 端没答话：${stderr}`)), 60_000),
      ),
    ]);
  } finally {
    child.stdin.end();
    // 关了标准输入 2 秒还没退，就强杀，不留后台代理
    const killer = setTimeout(() => child.kill(), 2_000);
    child.once('exit', () => clearTimeout(killer));
    if (child.exitCode !== null) clearTimeout(killer);
  }
  expect(answers.find((item) => item.id === 1)?.result, stderr).toMatchObject({
    protocolVersion: 1,
  });
  expect(answers.find((item) => item.id === 2)?.result?.['sessionId']).toEqual(expect.any(String));
});
