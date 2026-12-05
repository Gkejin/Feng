import type { SkippedPlugin, StartMode, StoreRecovery } from './index.js';

/**
 * 基座单独跑（后台服务）时写进数据文件夹的运行地址：
 * 别的进程照这份文件找到端口和令牌，不用等窗口壳经 parentPort 转交。
 */
export interface BaseRuntimeAddress {
  /** 基座 HTTP 服务的端口；只监听回环地址。 */
  readonly port: number;
  /** 请求要带的令牌，放在 x-assistant-token 请求头里。 */
  readonly token: string;
  /** 基座进程编号：判断这份地址还活着没有，也方便给它发关停信号。 */
  readonly pid: number;
  /** 基座版本，和 /version 返回的一致。 */
  readonly version: string;
  /** 基座起来的时间（ISO 8601）。 */
  readonly startedAt: string;
  /** 基座入口所在的程序目录（绝对路径，正斜杠、小写盘符）；旧地址文件里没有时读成空串。 */
  readonly programRoot: string;
  /** 基座实际开的任务中心管道路径；老地址文件里没有时读成 undefined。 */
  readonly pipe?: string | undefined;
  /**
   * 这次基座所在的档位；老地址文件里没有时按正常档看。
   * 壳重拉基座后是照这份文件接管握手结果的，档位不写进来，界面就永远显示正常档。
   */
  readonly startMode?: StartMode | undefined;
  /** 被档位跳过装载的插件（带中文名）；老地址文件里没有时按空清单看。 */
  readonly skippedPlugins?: readonly SkippedPlugin[] | undefined;
  /** 降档原因一句话；老地址文件里没有时按空串看。 */
  readonly startModeReason?: string | undefined;
  /** 上次可用配置的写入时间（ISO）；老地址文件里没有时按空串看。 */
  readonly lastGoodAt?: string | undefined;
  /** 这次开库从备份恢复过才带上；没恢复或老地址文件里没有时为 null。 */
  readonly storeRecovery?: StoreRecovery | null | undefined;
}
