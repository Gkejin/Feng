// 风的 ptc 模式：公共名字、默认值与运行时契约。
// 这里不放任何外部实现的名字或标识；真运行时接进来时只要满足 PtcRuntime 接口。

/** 模型在 ptc 模式下唯一可见的工具。 */
export const RUN_CODE_TOOL_NAME = 'run_code';

/** 两种工作模式。验收过了，默认改成 ptc；classic 留着可切回。 */
export type WorkMode = 'ptc' | 'classic';
export const DEFAULT_WORK_MODE: WorkMode = 'ptc';

/** 整段程序与单个子调用的默认时限。 */
// 整段程序 10 分钟：一次调用要连着跑读、改、测试几步，2 分钟装不下一次类型检查加测试。
export const DEFAULT_TOTAL_TIMEOUT_MS = 600_000;
/**
 * 单条命令一次最多等这么久，也是整段程序能延到的最长时限。
 * 全量 e2e 要十几分钟，按整段程序默认的 10 分钟跑不完；命令显式要更久时按这里封顶。
 */
export const MAX_TIMEOUT_MS = 30 * 60 * 1000;
/** 不带 timeout 参数的工具（读、写、改、列目录）每次最多等这么久。 */
export const DEFAULT_PER_CALL_TIMEOUT_MS = 30_000;
/** 单次交回对话的字节上限。超了按 UTF-8 截断并注明。 */
export const DEFAULT_MAX_RETURN_BYTES = 16 * 1024;

/** 执行边界拦下直呼原生工具时的回话。 */
export const DIRECT_NATIVE_CALL_MESSAGE =
  'ptc 模式下不能直接调用原生工具，请改用 run_code：在代码里调用工具，并用 inspect(...) 交回结果。';

/** 假运行时没接真运行时之前，给启动时的明确报错。 */
export const RUNTIME_NOT_CONNECTED_MESSAGE =
  'ptc 模式需要运行时接入，当前还没有接；请先用 classic 模式，或注入测试用运行时。';

/** 程序拿到的一次工具调用结果。程序不碰文件与网络，只能拿到这些内容。 */
export interface ProgramToolOutput {
  /** 工具返回的所有 text 块连起来。 */
  text: string;
  /** 工具自己报的失败标记（非零退出码也算这里的失败，但值仍会交回程序）。 */
  isError: boolean;
  /** 工具的结构化细节，原样交给程序，不直接进对话。 */
  details: unknown;
}

/**
 * 看门狗模式：abort 到点就中止（默认，兼容独立模式）；
 * alert_only 到点只上报预警，不擅自中止，等上级叫停或自然完成。
 */
export type PtcWatchMode = 'alert_only' | 'abort';

/** 看门狗到点时上报的预警；只报不杀。 */
export interface PtcAlert {
  kind: 'total' | 'subcall';
  /** subcall 预警时是哪个工具。 */
  tool?: string;
  /** 已经过去的时间（毫秒）。 */
  elapsedMs: number;
  /** 到点的时限（毫秒）。 */
  limitMs: number;
  message: string;
}

/** 宿主给运行时的一个工具绑定。 */
export type PtcToolBinding = (
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

/** 一次程序执行请求。 */
export interface PtcRunRequest {
  /** 已经从 TypeScript 转成 JavaScript 的程序。 */
  code: string;
  /** 只允许程序调用这些工具绑定；没有绑定就没有能力。 */
  tools: Record<string, PtcToolBinding>;
  /** 程序显式交回结果的回调。 */
  inspect: (value: unknown) => void;
  /** 整段程序的中断信号：总时限或外部取消都走它。 */
  signal: AbortSignal;
  /** 整段程序的初始最长执行时间。 */
  timeoutMs: number;
  /**
   * 当前绝对截止时间（epoch 毫秒）。长命令可以把它往后推；运行时每轮中断检查和异步等待都读它，
   * 不能只认启动时算出的 timeoutMs，否则 QuickJS 的死循环和长命令都会按旧时限结束。
   */
  getDeadlineMs?: () => number;
  /** 看门狗模式；默认 abort。alert_only 下到点只报 onAlert，不擅自中止。 */
  watchMode?: PtcWatchMode;
  /** 看门狗到点的预警回调；alert_only 下靠它把预警上报给上级。 */
  onAlert?: (alert: PtcAlert) => void;
}

/** 一次程序执行的结果。错误信息写回对话，不在这里抛异常。 */
export interface PtcRunResult {
  ok: boolean;
  error?: string;
}

/**
 * 运行时接口。真运行时（ WASM 或每次起子进程）实现这个接口即可；
 * 只给测试用的假运行时在 fake-runtime.ts，不注册进正式入口。
 */
export interface PtcRuntime {
  run(request: PtcRunRequest): Promise<PtcRunResult>;
}

/** 每个子调用落进会话事件/工具结果 details 的记录。不含参数原值，避免把密钥写进日志。 */
export interface PtcSubcallEvent {
  type: 'ptc_subcall';
  parentToolCallId: string;
  index: number;
  tool: string;
  /** 只记参数键、类型与字节数，不记参数值。 */
  argsSummary: Record<string, string>;
  durationMs: number;
  resultBytes: number;
  ok: boolean;
  error?: string;
  /** 文件类工具的路径，给压缩器续接文件清单用；没有就省略。 */
  paths?: string[];
  timestamp: number;
}
