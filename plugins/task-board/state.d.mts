export declare const TASK_BOARD_HANDOFF_EVENT: string;

export interface TaskBoardTaskView {
  id: string;
  title: string;
  groupId: string;
  memberIds: string[];
  memberId?: string;
  status: string;
  failureReason?: string;
  sessionIds: string[];
  text: string;
  decisionId: string | null;
  createdAt: number;
  currentStep?: number;
  stepIndex?: number;
  steps?: string[];
  totalSteps?: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
}

export interface TaskBoardDecisionView {
  id: string;
  taskId: string;
  question: string;
  status: string;
  options: unknown[];
  selectedOptionId: string | null;
  createdAt: number;
  resolvedAt?: number;
  resolvedSeq?: number;
  submittable: boolean;
}

export interface TaskBoardLogView {
  id: string;
  taskId: string;
  sessionId: string;
  kind: string;
  text: string;
  at: number;
}

export interface TaskBoardUsageView {
  groupId: string;
  day: string;
  memberId: string;
  used: number;
  size: number;
  cost: number;
}

export interface TaskBoardView {
  tasks: TaskBoardTaskView[];
  decisions: TaskBoardDecisionView[];
  contextLoads: TaskBoardLogView[];
  logs: TaskBoardLogView[];
  usageByGroup: TaskBoardUsageView[];
  lastRecap: unknown;
}

export declare function createTaskBoardState(): Record<string, unknown>;
export declare function viewState(state: unknown): TaskBoardView;
export declare function queueTask(state: unknown, payload: unknown): TaskBoardTaskView;
export declare function acceptTask(state: unknown, payload: unknown): TaskBoardTaskView | null;
export declare function finishTask(state: unknown, payload: unknown): TaskBoardTaskView | null;
export declare function validateDecision(payload: unknown): any;
export declare function createDecision(state: any, payload: unknown): any;
export declare function resolveDecision(state: any, payload: unknown): any;
export declare function loadStaticContext(
  state: any,
  payload: unknown,
): { loaded: boolean; sessionId: string; log?: unknown };
export declare function loadDynamicContext(state: any, payload: unknown): unknown;
export declare function buildRecap(state: any, payload: unknown): any;
export declare function recordUsageForGroup(state: any, payload: unknown): any;
