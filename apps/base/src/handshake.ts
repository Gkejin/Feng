import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  HANDSHAKE_MESSAGE_TYPE,
  type BaseRuntimeAddress,
  type HandshakeMessage,
  type StartMode,
} from '@feng/contracts';
import { BASE_VERSION } from './version';

export interface HandshakeExtras {
  /** 本次基座实际所在的档位。 */
  readonly startMode: StartMode;
  /** 被档位跳过装载的插件编号。 */
  readonly skippedPlugins: readonly string[];
  /** 降档原因一句话；正常档为空串。 */
  readonly startModeReason?: string;
  /** 上次可用配置的写入时间（ISO）；没有这份配置时为空串。 */
  readonly lastGoodAt?: string;
}

export function buildHandshakeMessage(
  port: number,
  token: string,
  extras?: HandshakeExtras,
): HandshakeMessage {
  return {
    type: HANDSHAKE_MESSAGE_TYPE,
    version: BASE_VERSION,
    port,
    token,
    // 档位要随握手一起报给壳，界面才知道这次是不是退到了更小的插件组。
    startMode: extras?.startMode ?? 'normal',
    skippedPlugins: extras?.skippedPlugins ?? [],
    startModeReason: extras?.startModeReason ?? '',
    lastGoodAt: extras?.lastGoodAt ?? '',
  };
}

/** 运行时地址：单独跑的基座没有 parentPort，端口和令牌只在这份文件里。 */
export function buildRuntimeAddress(
  port: number,
  token: string,
  programRoot: string = '',
): BaseRuntimeAddress {
  return {
    port,
    token,
    pid: process.pid,
    version: BASE_VERSION,
    startedAt: new Date().toISOString(),
    programRoot,
  };
}

/**
 * 先写同目录临时文件再改名：读的一方要么读到完整一份，要么读不到，不会读到写了一半的 JSON。
 * 文件里有令牌，只给自己可读。
 */
export function writeRuntimeAddress(file: string, address: BaseRuntimeAddress): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${String(process.pid)}.tmp`;
  writeFileSync(temp, `${JSON.stringify(address, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, file);
}

/** 退出时删掉地址文件；删不掉（盘只读、已经被删）也不能挡住关停。 */
export function removeRuntimeAddress(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // 关停路径上删不掉只能算了，下次启动会覆盖。
  }
}

interface ParentPortLike {
  postMessage(message: unknown): void;
}

/** utilityProcess 里没有 stdout 握手：token 只经 parentPort 消息交给窗口壳。 */
export function sendHandshake(port: number, token: string, extras?: HandshakeExtras): void {
  const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike | null })
    .parentPort;
  parentPort?.postMessage(buildHandshakeMessage(port, token, extras));
}
