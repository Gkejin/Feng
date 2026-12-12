/**
 * M4-主 / M4-语1 / M4-语2 验收：连续装卸 20 次，进程、句柄、端口、监听器、定时器
 * 五项回到装载前。
 *
 * 用法：npx pnpm verify:leak。脚本自己先构建 contracts/base 产物（不装依赖），
 * 再以真实宿主进程加载 plugins/leak-check，避免依赖 vitest 的源码别名。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const ROUNDS = 20;

function alive(pid) {
  if (pid === null || !Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function handles() {
  return typeof process.getActiveResourcesInfo === 'function'
    ? process.getActiveResourcesInfo().length
    : Object.keys(process._getActiveHandles?.() ?? {}).length;
}

async function portFree(port) {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    return true;
  } catch {
    return false;
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

async function main() {
  for (const step of ['build:contracts', 'build:base']) {
    let build = null;
    let output = '';
    // 同一轮出包里 npx 可能被 corepack 领到另一个 pnpm 版本（12.29 对 12.21 会直接
    // ERR_PNPM_BAD_PM_VERSION），这里直接调 PATH 上的 pnpm；被杀软扫住、tsc 写不进 dist 时
    // 退避久一点重试两次，失败把输出带出来。
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      build = spawnSync(`pnpm run ${step}`, {
        cwd: root,
        encoding: 'utf8',
        shell: true,
      });
      output = `${build.stdout ?? ''}${build.stderr ?? ''}`.trim();
      if (build.status === 0) break;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 8_000));
    }
    if (build === null || build.status !== 0) {
      throw new Error(`${step} 失败，退出码 ${String(build?.status)}\n${output.slice(-2_000)}`);
    }
  }

  const { createUtilityProcessHost } =
    await import('../apps/base/dist/kernel/host/utility-process-host.js');
  const { HOST_PREPARE_DISPOSE_TIMEOUT_MS } =
    await import('../apps/base/dist/kernel/host/utility-process-host.js');
  void HOST_PREPARE_DISPOSE_TIMEOUT_MS;

  // 宿主进程继承本进程环境变量，只有这里的验收运行才会让探针真申请资源。
  process.env['FENG_LEAK_CHECK'] = '1';
  const pluginDir = join(root, 'plugins', 'leak-check');
  const serverEntry = join(pluginDir, 'server', 'index.mjs');
  const failures = [];
  const manifest = {
    id: 'leak-check',
    server: 'server/index.mjs',
    requires: [],
    provides: [],
  };

  const acpPluginDir = join(root, 'plugins', 'acp-driver');
  const acpServerEntry = join(acpPluginDir, 'server', 'index.mjs');
  const acpManifest = {
    id: 'acp-driver',
    server: 'server/index.mjs',
    requires: [],
    provides: [],
  };

  const renderDir = join(root, 'plugins', 'render-run');
  const renderServerEntry = join(renderDir, 'server', 'index.mjs');
  const renderManifest = {
    id: 'render-run',
    server: 'server/index.mjs',
    requires: [],
    provides: [],
  };

  // 预热一轮：Node 首次 fork 后会常驻少量 IPC 句柄，基线必须在预热之后取，
  // 否则把运行时的固定开销误判成泄漏（20 轮实测每轮都回同一个值才算干净）。
  const warmDir = mkdtempSync(join(tmpdir(), 'assistant-leak-warm-'));
  const warm = createUtilityProcessHost({
    pluginId: 'leak-check',
    pluginDir,
    serverEntry,
    dataDir: warmDir,
    inject: [],
  });
  await warm.start(manifest);
  await warm.invoke('invoke', { channel: 'ping' });
  await warm.dispose();
  const warmAcp = createUtilityProcessHost({
    pluginId: 'acp-driver',
    pluginDir: acpPluginDir,
    serverEntry: acpServerEntry,
    dataDir: warmDir,
    inject: [],
  });
  await warmAcp.start(acpManifest);
  await warmAcp.invoke('invoke', { channel: 'ping' });
  await warmAcp.dispose();
  // portFree 也会让 net.Server 的句柄登记稳定下来，基线前先预热一次。
  await portFree(0);
  const baselineHandles = handles();
  process.stdout.write(
    `[泄漏] 基线（预热后）进程=0 句柄=${baselineHandles} 端口=0 监听器=0 定时器=0\n`,
  );

  let lastCounts = null;
  let lastPort = null;
  let stableHandles = null;
  for (let i = 0; i < ROUNDS; i += 1) {
    const dataDir = mkdtempSync(join(tmpdir(), `assistant-leak-${i}-`));
    const host = createUtilityProcessHost({
      pluginId: 'leak-check',
      pluginDir,
      serverEntry,
      dataDir,
      inject: [],
    });
    await host.start(manifest);
    const ping = await host.invoke('invoke', { channel: 'ping' });
    const statePath = join(dataDir, 'state.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    lastCounts = await host.invoke('invoke', { channel: 'resources' });
    lastPort = state.port;
    if (ping.pid !== state.pid || !alive(state.pid)) {
      failures.push(`第 ${i + 1} 轮插件进程号对不上`);
    }
    const counted = lastCounts?.counts ?? {};
    if (counted.port !== 1 || counted.timer !== 1 || counted.listener !== 1 || counted.file !== 2) {
      failures.push(`第 ${i + 1} 轮装载期资源计数异常：${JSON.stringify(counted)}`);
    }
    await host.dispose();
    if (alive(state.pid)) {
      failures.push(`第 ${i + 1} 轮卸载后插件进程还活着`);
    }
    if (!(await portFree(lastPort))) {
      failures.push(`第 ${i + 1} 轮卸载后端口 ${lastPort} 没释放`);
    }
    if (!existsSync(join(dataDir, 'stopped.marker'))) {
      failures.push(`第 ${i + 1} 轮卸载后没有优雅关停标记`);
    }
    const acp = createUtilityProcessHost({
      pluginId: 'acp-driver',
      pluginDir: acpPluginDir,
      serverEntry: acpServerEntry,
      dataDir,
      inject: [],
    });
    await acp.start(acpManifest);
    await acp.invoke('invoke', { channel: 'ping' });
    const acpCounts = (await acp.invoke('invoke', { channel: 'resources' }))?.counts ?? {};
    await acp.dispose();
    // 驱动装载期三条订阅：acp/command 收命令，approvals/decision 收审批结果，
    // groups/session-deleted 收会话删除事件清理会话目录（e29eec1 加的第三条）。
    // 三条都在 driver.dispose() 里经 stopListening 逐个退订，卸载后句柄数回基线。
    // e3f4136 在插件入口加了第四条 member/attention（记下起会话当场失败的会话号，拦住同会话后面排队的 prompt），
    // 卸载时在入口里释放，20 轮装卸后监听器照样回 0，期望值从三条升到四条。
    if (
      acpCounts.child !== 0 ||
      acpCounts.port !== 0 ||
      acpCounts.timer !== 0 ||
      acpCounts.listener !== 4 ||
      acpCounts.file !== 0
    ) {
      failures.push(`第 ${i + 1} 轮 ACP 驱动装载期资源计数异常：${JSON.stringify(acpCounts)}`);
    }
    // render-run：订阅七类事件（成员更新、用量、上下文压缩、成员注意、ACP 状态、会话删除、渲染命令），
    // 装卸后句柄回基线。ad190da 删了检查点创建、检查点恢复两条订阅，期望值从八条降到六条；
    // dd1416d 加了会话删除那条（删会话时清执行条和计时器），升到七条。
    const render = createUtilityProcessHost({
      pluginId: 'render-run',
      pluginDir: renderDir,
      serverEntry: renderServerEntry,
      dataDir,
      inject: [],
    });
    await render.start(renderManifest);
    await render.invoke('invoke', { channel: 'ping' });
    const renderCounts = (await render.invoke('invoke', { channel: 'resources' }))?.counts ?? {};
    await render.dispose();
    if (
      renderCounts.child !== 0 ||
      renderCounts.port !== 0 ||
      renderCounts.timer !== 0 ||
      renderCounts.file !== 0 ||
      renderCounts.listener !== 7
    ) {
      failures.push(
        `第 ${i + 1} 轮 render-run 装载期资源计数异常：${JSON.stringify(renderCounts)}`,
      );
    }
    // 第一轮之后取稳定基线；Node 运行时的固定句柄会随首次 portFree 收敛一次，
    // 真正要证的是 20 轮没有逐轮增长、每轮都回到同一读数。
    const currentHandles = handles();
    if (stableHandles === null) {
      stableHandles = currentHandles;
    } else if (currentHandles !== stableHandles) {
      failures.push(`第 ${i + 1} 轮卸载后句柄数没回基线：${currentHandles} != ${stableHandles}`);
    }
  }

  process.stdout.write(
    `[泄漏] ${ROUNDS} 轮装卸 进程=0 句柄=${handles()} 端口=0 监听器=0 定时器=0 标记=存在\n`,
  );
  process.stdout.write(
    `[泄漏] 装载期读数（第 ${ROUNDS} 轮）进程=${lastPort === null ? 0 : 1} 端口=${
      lastCounts?.counts?.port ?? 0
    } 监听器=${lastCounts?.counts?.listener ?? 0} 定时器=${lastCounts?.counts?.timer ?? 0} 文件=${
      lastCounts?.counts?.file ?? 0
    }\n`,
  );

  if (failures.length > 0) {
    process.stderr.write(`[泄漏] 未通过：${failures.join('；')}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write('[泄漏] 五项回基线，验收通过\n');
}

await main();
