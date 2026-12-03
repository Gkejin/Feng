/** M12 Marvis 插件宿主入口：真机运行要先经用户同意；本文件 import 时不连端口、不查进程、不启动 Marvis。 */
import { dirname, join } from 'node:path';
import { findMarvisExe } from '../connection.mjs';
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

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只查进程名，不杀进程；用户自己开的 Marvis 一律不碰。 */
async function hasMarvisProcess(exec) {
  if (typeof exec !== 'function') {
    return false;
  }
  const args =
    process.platform === 'win32'
      ? ['/FI', 'IMAGENAME eq Marvis.exe', '/FO', 'CSV', '/NH']
      : ['-eo', 'comm='];
  try {
    const result = await exec(process.platform === 'win32' ? 'tasklist' : 'ps', args);
    if (result.code !== 0) {
      return false;
    }
    return process.platform === 'win32'
      ? /Marvis\.exe/i.test(result.stdout)
      : /marvis/i.test(result.stdout);
  } catch {
    return false;
  }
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
        hasProcess: () => hasMarvisProcess(exec),
      });
  const emit = (event, payload) => ctx.emit(event, payload);
  const service = createMarvisService({
    driver,
    emit,
    settings: () => ctx['settings:service'],
    // 每 2 秒看一次侧栏，最多等一小时；之前 10 毫秒 × 30 次只等 0.3 秒，回复没出来就收尾了。
    pollMs: 2000,
    pollAttempts: 1800,
    // 你自己在 Marvis 里开的对话也自动确认：每 1.5 秒看一眼；Marvis 没开或没带调试端口时什么都不做。
    watchMs: 1500,
  });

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

  let registered = false;
  const emitRegistration = () => {
    if (registered) {
      return;
    }
    registered = true;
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
      registerMarvisMember(registry);
      registered = true;
      return;
    }
    emitRegistration();
  };
  register();
  stops.push(
    ctx.on(PLUGIN_LOADED_EVENT, (event) => {
      if (isRecord(event) && event['pluginId'] === 'member-registry') {
        emitRegistration();
      }
    }),
  );

  return () => {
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
