export declare const SUPPORTED_PROTOCOL_VERSION: string;
export declare const LEGACY_TOOL_NAMES: readonly string[];
export declare const SCHEDULER_TOOL_NAMES: readonly string[];
export declare const COMMANDER_TOOL_NAMES: readonly string[];
export declare const EXECUTOR_TOOL_NAMES: readonly string[];
export declare const KNOWLEDGE_TOOL_NAMES: readonly string[];
/** 管家群里的风才有的工具：六个管家工具加资料库的搜笔记、读原文。 */
export declare const BUTLER_TOOL_NAMES: readonly string[];
export declare const TOOL_NAMES: readonly string[];
/** 派活确认看到这件已在任务中心排着时回的那句（回执 status 为 queued，note 以它开头）。 */
export declare const DISPATCH_QUEUED_TEXT: string;

/** 工具 task_watch_decision 的定夺：retry_request 只重问这一次（首包后断流、首包等太久），会话和已读内容都留着。 */
export declare const WATCH_DECISIONS: readonly [
  'continue',
  'stop_command',
  'stop_session',
  'retry_request',
];
export type WatchDecision = (typeof WATCH_DECISIONS)[number];

/** 等交回的期间从管道收到的派活通知；没有编号的队列提醒 taskId 是空串。 */
export interface TaskWaitNotice {
  readonly kind: string;
  readonly message: string;
  /** ISO 时间；推送没带时间时是空串。 */
  readonly at: string;
  readonly taskId: string;
}

/** 等交回用的推送订阅：next() 只叫醒，回执里可能带一帧通知。 */
export interface TaskMcpPushSubscription {
  next(): Promise<unknown>;
  close?(): void;
  readonly alive?: boolean;
}

/** 写命令超时回包：命令已送出、基座还没回话，可能已经生效，按请求号查结果或原样重试。 */
export interface WriteCommandTimeoutResult {
  readonly commandSent: true;
  readonly requestId: string;
  readonly note: string;
}

/** query_task 带 requestId 时按请求号查写命令结果：命中 found:true 并带那次的 result。 */
export interface ReceiptQueryResult {
  readonly requestId: string;
  readonly found: boolean;
  readonly result?: unknown;
  readonly error?: string;
}

export interface McpServer {
  handleMessage(message: Record<string, unknown>): Promise<Record<string, unknown> | null>;
}

export declare function toolNamesFor(
  role: unknown,
  options?: { readonly butler?: boolean },
): readonly string[];

/** 按工具的 inputSchema 查一次 tools/call 的参数；全都对得上回空串，否则回一句「参数不对：…」的原因。 */
export declare function checkToolArgs(name: string, args: Record<string, unknown>): string;

export declare function createMcpServer(options?: {
  sendCommand?: (command: Record<string, unknown>) => Promise<unknown>;
  /** 'executor' 只给看任务卡、报卡住、报一声还在做；不给就是主脑（调度）。 */
  role?: unknown;
  memberId?: unknown;
  /** 执行层的会话编号：按它找手上那件。 */
  sessionId?: unknown;
  /** 主助手的在岗身份：接岗不填 who、交岗不填 who 时按它记，在岗者调调度工具时也用它刷新动静。 */
  owner?: unknown;
  /** 搜索笔记、读原文：发给外壳的知识库命令；不给就报连不上。 */
  knowledge?: (command: Record<string, unknown>) => Promise<unknown>;
  /** 管家群里的风：多给六个管家工具。 */
  butler?: boolean;
  /** 管家确认卡挂在哪段群会话里。 */
  conversationId?: unknown;
  /** 等交回时用的推送订阅：测试可注入，false 关掉；后两个参数是订阅事件和通知收集器。 */
  pushStream?:
    | false
    | ((
        taskId: string,
        events?: readonly string[],
        notices?: { add(frame: unknown): void },
      ) => TaskMcpPushSubscription | null | Promise<TaskMcpPushSubscription | null>);
  /** 等交回、派活确认用的钟和睡：测试注入假时钟，不真等。 */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 往调用方推 MCP 通知（task_wait 的进度）；不给就不推。 */
  notify?: (message: Record<string, unknown>) => void;
}): McpServer;
/** 某个工具名是不是会改任务中心的写工具（超时回「可能已生效 + 请求号」的那批）。 */
export function isWriteCenterTool(name: string): boolean;
