import {
  HANDSHAKE_MESSAGE_TYPE,
  type BaseRuntimeAddress,
  type HandshakeMessage,
  type SkippedPlugin,
  type StartMode,
  type StoreRecovery,
} from '@feng/contracts';
import { BASE_VERSION } from './version';

export interface HandshakeExtras {
  /** 本次基座实际所在的档位。 */
  readonly startMode: StartMode;
  /** 被档位跳过装载的插件，带中文名。 */
  readonly skippedPlugins: readonly SkippedPlugin[];
  /** 降档原因一句话；正常档为空串。 */
  readonly startModeReason?: string;
  /** 上次可用配置的写入时间（ISO）；没有这份配置时为空串。 */
  readonly lastGoodAt?: string;
  /** 这次开库从备份恢复过才带上；没恢复为 null。 */
  readonly storeRecovery?: StoreRecovery | null;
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
    // 坏库被备份顶回来的事实要随握手报给壳：界面据此出「已从备份恢复」横幅。
    storeRecovery: extras?.storeRecovery ?? null,
  };
}

/** 运行时地址：单独跑的基座没有 parentPort，端口和令牌只在这份文件里。 */
export function buildRuntimeAddress(
  port: number,
  token: string,
  programRoot = '',
  pipe?: string,
  extras?: HandshakeExtras,
): BaseRuntimeAddress {
  return {
    port,
    token,
    pid: process.pid,
    version: BASE_VERSION,
    startedAt: new Date().toISOString(),
    programRoot,
    pipe,
    // 档位、跳过清单和备份恢复的事实都要落进地址文件：壳重新拉起基座后照这份文件接管，
    // 不再经过 parentPort 握手，只写端口和令牌会让界面永远看到正常档。
    startMode: extras?.startMode ?? 'normal',
    skippedPlugins: extras?.skippedPlugins ?? [],
    startModeReason: extras?.startModeReason ?? '',
    lastGoodAt: extras?.lastGoodAt ?? '',
    storeRecovery: extras?.storeRecovery ?? null,
  };
}

// 写地址文件和收紧权限已搬到 runtime-address.ts；这里保留导出，调用方不用改。
export { removeRuntimeAddress, writeRuntimeAddress } from './runtime-address';

interface ParentPortLike {
  postMessage(message: unknown): void;
}

/** utilityProcess 里没有 stdout 握手：token 只经 parentPort 消息交给窗口壳。 */
export function sendHandshake(port: number, token: string, extras?: HandshakeExtras): void {
  const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike | null })
    .parentPort;
  parentPort?.postMessage(buildHandshakeMessage(port, token, extras));
}
