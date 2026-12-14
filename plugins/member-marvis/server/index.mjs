/** M12 Marvis 插件宿主入口：真机运行要先经用户同意；本文件 import 时不连端口、不查进程、不启动 Marvis。 */
import { dirname, join } from 'node:path';
import {
  MARVIS_CDP_URL,
  MARVIS_PORT_STATE,
  findMarvisExe,
  probeMarvisPort,
} from '../connection.mjs';
import { createMarvisDriver } from '../driver.mjs';
import { createFakeMarvisDriver } from '../fake-driver.mjs';
import {
  ACP_COMMAND_EVENT,
  MARVIS_MEMBER_ID,
  PLUGIN_LOADED_EVENT,
  createMarvisService,
  marvisMemberDefinition,
  registerMarvisMember,
} from '../index.mjs';

const MEMBER_REGISTRY_COMMAND_EVENT = 'member-registry/command';
const MARVIS_INSTALL_ROOT = join(
  process.env['ProgramFiles'] ?? 'C:\\Program Files',
  'Tencent',
  'Marvis',
  'Application',
);
const INSTALL_SCAN_REASON =
  `扫描 Marvis 安装目录 ${MARVIS_INSTALL_ROOT} 是为了找出版本号最大且含 Marvis.exe 的安装；` +
  '该目录已由清单 fengApp.readonlyPaths 声明为只读路径，插件只通过 ctx.fs(scope) 读取。';
const ONLINE_CHECK_MS = 1500;

/**
 * 调试端口探测：只发只读的 /json/version（认不出时再看 /json/list），不拉起、不关闭 Marvis。
 * 9222 被别的程序占着不算 Marvis 在线，自动确认不去碰它。
 */
async function marvisPortUp() {
  const { state } = await probeMarvisPort((url) => globalThis.fetch(url), MARVIS_CDP_URL);
  return state === MARVIS_PORT_STATE.marvis;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 本机 Marvis 真正跑的是 MarvisSvr.exe，老版本才叫 Marvis.exe：两个名字都得认。
const MARVIS_PROCESS_NAMES = Object.freeze(['Marvis.exe', 'MarvisSvr.exe']);
// 一次 Win32_Process 查询就把进程名和命令行一起拿到，才看得出带没带调试端口。
// 制表符写成 [char]9：模板串里写反引号会把自己截断。
const MARVIS_PROCESS_QUERY =
  "@(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Marvis.exe' -or $_.Name -eq 'MarvisSvr.exe' }) | " +
  'ForEach-Object { $_.Name + [char]9 + $_.ProcessId + [char]9 + $_.CommandLine }';
const MARVIS_DEBUG_PORT_FLAG = /--remote-debugging-port(?:=|\s|$)/i;

/** powershell 的 TSV 只收 Marvis 的两行：名字 \t 编号 \t 命令行。 */
function parseMarvisProcessLines(stdout) {
  const found = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const text = line.trim();
    if (text === '') {
      continue;
    }
    const [name = '', , ...rest] = text.split('\t');
    const hit = MARVIS_PROCESS_NAMES.find(
      (item) => item.toLowerCase() === name.trim().toLowerCase(),
    );
    if (hit === undefined) {
      continue;
    }
    found.push({ name: hit, commandLine: rest.join('\t') });
  }
  return found;
}

/** powershell 查不动时退回只看名字：读不到命令行，按「没带端口」处理，绝不干等。 */
async function listMarvisNames(exec) {
  try {
    const result = await exec('tasklist', ['/FO', 'CSV', '/NH']);
    if (result.code !== 0) {
      return [];
    }
    return [...String(result.stdout ?? '').matchAll(/"(Marvis(?:Svr)?\.exe)"/gi)].map((match) => ({
      name: match[1],
      commandLine: null,
    }));
  } catch {
    return [];
  }
}

/**
 * 看 Marvis 在不在跑、带没带调试端口：'none' 没进程、'with-port' 带着端口、
 * 'without-port' 在跑但没带端口。只查不碰：不杀进程、不关窗口，用户自己开的 Marvis 一律不动。
 */
export async function detectMarvisProcess(exec, platform = process.platform) {
  if (typeof exec !== 'function') {
    return 'none';
  }
  if (platform !== 'win32') {
    try {
      const result = await exec('ps', ['-eo', 'comm=']);
      if (result.code !== 0) {
        return 'none';
      }
      // 别家系统只看得到进程名，读不到命令行：在跑就算没带端口。
      return /marvis/i.test(result.stdout) ? 'without-port' : 'none';
    } catch {
      return 'none';
    }
  }
  let processes;
  try {
    const result = await exec('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      MARVIS_PROCESS_QUERY,
    ]);
    processes =
      result.code === 0 ? parseMarvisProcessLines(result.stdout) : await listMarvisNames(exec);
  } catch {
    processes = await listMarvisNames(exec);
  }
  if (processes.length === 0) {
    return 'none';
  }
  // 每一条 Marvis 进程的命令行都带着调试端口才算带端口；有一条没有就按没带处理。
  const allWithPort = processes.every(
    (item) => typeof item.commandLine === 'string' && MARVIS_DEBUG_PORT_FLAG.test(item.commandLine),
  );
  return allWithPort ? 'with-port' : 'without-port';
}

/**
 * 注入给真驱动的探测：在跑但没带调试端口才返回 true，连接层照这个当场报「先退出再用风打开」，
 * 不再重复拉起、干等端口。带着端口的不拦它，交给端口探测。
 */
export async function hasMarvisProcess(exec, platform = process.platform) {
  return (await detectMarvisProcess(exec, platform)) === 'without-port';
}

/**
 * 注入给真驱动的启动器：静默拉起，不等待用户交互，也不在结束时关闭 Marvis。
 * 导出只为单测能直接验拉起参数（工作目录）。
 */
export function createLauncher(ctx, resources, fs) {
  const emitLaunchError = (message) => {
    ctx.emit('dispatch/notice', {
      type: 'dispatch/notice',
      pluginId: 'member-marvis',
      kind: 'marvis_problem',
      message,
      at: Date.now(),
    });
  };
  return async (args) => {
    let exePath;
    try {
      exePath = await findMarvisExe(null, MARVIS_INSTALL_ROOT, fs);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `${INSTALL_SCAN_REASON} 读取失败：${reason}`;
      emitLaunchError(message);
      throw new Error(message, { cause: error });
    }
    if (exePath === null || exePath === undefined) {
      const message = `${INSTALL_SCAN_REASON} 没在 ${MARVIS_INSTALL_ROOT} 里找到可用的 Marvis 程序，请确认是否已安装。`;
      emitLaunchError(message);
      throw new Error('这台电脑上没找到 Marvis 程序，请先安装 Marvis');
    }
    if (process.platform !== 'win32') {
      const message = `Marvis 目前只能在 Windows 电脑上打开，当前系统无法启动（${exePath}）。`;
      emitLaunchError(message);
      throw new Error(message);
    }
    // cmd 的 start 只负责把 GUI 程序拉起后立即返回，不等待 Marvis 退出；
    // 命令经基座 exec.run 登记，插件不在本模块直接拿 child_process。
    // 工作目录给 Marvis 自己所在的目录：不给的话 Marvis 会继承风的「程序」文件夹，
    // 风全退了它还占着，启动器换版改名就报「另一个进程正在使用此文件」。
    // 起子进程带 windowsHide：基座 exec.run 的 startExec 固定 windowsHide: true，
    // cmd.exe / powershell 和它们拉起的 Marvis 都不会闪出控制台窗口。
    let result;
    try {
      result = await resources.exec.run(
        'cmd.exe',
        ['/d', '/s', '/c', 'start', '', exePath, ...args],
        { timeoutMs: 5000, cwd: dirname(exePath) },
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `没能打开 Marvis 程序（位置：${exePath}，原因：${reason}）`;
      emitLaunchError(message);
      throw new Error(message, { cause: error });
    }
    if (result.code !== 0) {
      const detail = String(result.stderr ?? '').trim();
      const message = `没能打开 Marvis（${exePath}），状态码 ${String(result.code)}${detail === '' ? '' : `，${detail}`}。`;
      emitLaunchError(message);
      throw new Error(message);
    }
  };
}

export default async function apply(ctx, resources) {
  const fs = ctx.fs();
  const exec = (command, args) => resources.exec.run(command, args, { timeoutMs: 5000 });
  const e2eFake = process.env['FENG_E2E_FAKE_MEMBERS'] === '1';
  const fake = e2eFake || process.env['FENG_MARVIS_FAKE'] === '1';
  if (e2eFake) {
    process.stderr.write('[e2e] 成员 marvis 使用假驱动，真驱动未构造\n');
  }
  const driver = fake
    ? createFakeMarvisDriver()
    : createMarvisDriver({
        launcher: createLauncher(ctx, resources, fs),
        // 进程探测同时认 Marvis.exe / MarvisSvr.exe 并读命令行：开着但没带调试端口就不拉起。
        hasProcess: () => hasMarvisProcess(exec),
      });
  const emit = (event, payload) => ctx.emit(event, payload);
  const service = createMarvisService({
    driver,
    emit,
    // 对话号落盘走宿主文件能力（ctx.fs）、数据目录取 resources.dataDir：不传进去服务里拿到的是空对象，
    // 一开机就报「ctx.fs is not a function」，Marvis 插件整个起不来（2026-12-08 建群勾不到 Marvis）。
    ctx,
    resources,
    settings: () => ctx['settings:service'],
    // 每 2 秒看一次侧栏，最多等一小时；之前 10 毫秒 × 30 次只等 0.3 秒，回复没出来就收尾了。
    pollMs: 2000,
    pollAttempts: 1800,
    // 你自己在 Marvis 里开的对话也自动确认：每 1.5 秒看一眼；Marvis 没开或没带调试端口时什么都不做。
    watchMs: 1500,
  });

  // Marvis 启动当事件：调试端口一通就开自动确认和查看定时器，端口一断就停。
  // 假驱动不碰本机端口；真驱动每 1.5 秒只读探测一次，重叠的探测直接跳过。
  let onlineTimer = null;
  if (!fake) {
    let checking = false;
    const checkOnline = () => {
      if (checking) return;
      checking = true;
      void marvisPortUp()
        .then((up) => service.setMarvisOnline(up))
        .catch(() => service.setMarvisOnline(false))
        .finally(() => {
          checking = false;
        });
    };
    checkOnline();
    onlineTimer = globalThis.setInterval(checkOnline, ONLINE_CHECK_MS);
    onlineTimer.unref?.();
  }

  const stops = [];
  stops.push(
    ctx.on(ACP_COMMAND_EVENT, (payload) => {
      if (!isRecord(payload) || payload['memberId'] !== MARVIS_MEMBER_ID) {
        return;
      }
      void service.handleAcpCommand(payload).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        emit('dispatch/notice', {
          type: 'dispatch/notice',
          pluginId: 'member-marvis',
          kind: 'marvis_problem',
          message,
          at: Date.now(),
        });
      });
    }),
  );
  stops.push(
    ctx.on('approvals/decision', (payload) => {
      void service.handleApprovalDecision(payload).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        emit('dispatch/notice', {
          type: 'dispatch/notice',
          pluginId: 'member-marvis',
          kind: 'marvis_problem',
          message,
          at: Date.now(),
        });
      });
    }),
  );

  stops.push(
    ctx.on('member-marvis/command', (payload) => {
      if (isRecord(payload) && payload['op'] === 'open') void service.openMarvis();
    }),
  );

  // registered 只记「已直接登记进注册表」或「名单插件装好后补发过一次」。开机时名单插件可能比本插件晚装好，
  // 这时先发的那条登记没人接；不能因为发过一次就记成已登记，否则名单插件装好后不再补发，建群勾不到 Marvis。
  let registered = false;
  /** 直接登记进注册表时交回的撤销函数：插件关掉时调，把 Marvis 撤出派活名单。 */
  let unregisterMarvis = null;
  const emitRegistration = () => {
    emit(MEMBER_REGISTRY_COMMAND_EVENT, {
      type: MEMBER_REGISTRY_COMMAND_EVENT,
      op: 'register',
      memberId: MARVIS_MEMBER_ID,
      definition: marvisMemberDefinition(),
    });
  };
  const register = () => {
    let registry;
    try {
      registry = ctx['member-registry:registry'] ?? ctx['registry'];
    } catch {
      // 基座没有注入注册表时走消息注册，下面统一处理 undefined。
    }
    if (registry !== undefined && registry !== null) {
      unregisterMarvis = registerMarvisMember(registry);
      registered = true;
      return;
    }
    emitRegistration();
  };
  register();
  stops.push(
    ctx.on(PLUGIN_LOADED_EVENT, (event) => {
      if (isRecord(event) && event['pluginId'] === 'member-registry' && !registered) {
        registered = true;
        emitRegistration();
      }
    }),
  );

  return () => {
    if (onlineTimer !== null) globalThis.clearInterval(onlineTimer);
    // 插件关掉时把 Marvis 撤出派活名单，再开时 register() 重新登记。
    try {
      unregisterMarvis?.();
    } catch {
      // 注册表已先卸载时撤不了也不挡别的清理。
    }
    unregisterMarvis = null;
    for (const stop of stops) {
      try {
        stop();
      } catch {
        // 插件卸载时监听可能已经没了。
      }
    }
    void service.dispose().catch(() => undefined);
  };
}
