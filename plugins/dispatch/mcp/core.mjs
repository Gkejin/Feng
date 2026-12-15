/* global process, setTimeout */
/** M9 MCP 核心：手写 JSON-RPC 2.0 + 最小生命周期 + tools/list/call，不依赖 MCP SDK。 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { TASK_CENTER_AWAIT_DISPATCH } from '@feng/contracts';
import { BATCH_EXIT, waitForBatch } from './batch-wait.mjs';
import {
  activeOnlyCenter,
  activeOnlyPayload,
  describeWait,
  openPipePushStream,
  pollTask,
  statusText,
  taskFromReply,
  WAIT_STOP_STATUSES,
} from './wait.mjs';

/** 等交回时订的推送：状态变化和派活通知都要；通知正文从连接帧里自己抄。 */
const WAIT_PUSH_EVENTS = Object.freeze(['task_changed', 'dispatch_notice', 'watch_alert']);

export const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';

/** 派活只有风后台在跑才行：连不上时直接报这句，不静默写进任务库或待写文件。 */
export const DISPATCH_OFFLINE_ERROR = '风后台没在跑，派不了：开风或等后台起来再派';
/** 派活专用通道连不上后台时回这个哨兵，core 见到就报上面的错，不读回执。 */
export const DISPATCH_BACKEND_DOWN = Object.freeze({ backendDown: true });

/** 主助手原有的三件：派活、查任务、发群消息。 */
export const LEGACY_TOOL_NAMES = Object.freeze([
  'dispatch_task',
  'query_task',
  'send_group_message',
]);
/** 等交回和要紧动静：派完一件调 task_wait，派了一批用 task_wait_batch 一起等，挂着听交回、卡住、失联、换人、出错调 task_events；都不用另起等待命令。 */
export const WAIT_TOOL_NAMES = Object.freeze(['task_wait', 'task_wait_batch', 'task_events']);
/** 看门狗定夺：retry_request 只重问这一次（首包后断流、首包等太久），会话和已读内容都留着。 */
export const WATCH_DECISIONS = Object.freeze([
  'continue',
  'stop_command',
  'stop_session',
  'retry_request',
]);
/**
 * 任务中心里调度能做的：发布、改、取消、验收、退回、换人、看全部。
 * 任务中心不自动派：成员只在点名派（dispatch_task、task_reassign、发布时 dispatchNow）时开工，
 * 原来开关自动派的 task_pause / task_resume 没东西可开关，已删掉。
 */
export const SCHEDULER_TOOL_NAMES = Object.freeze([
  'task_publish',
  'task_start',
  'task_edit',
  'task_cancel',
  'task_accept',
  'task_reject',
  'task_reassign',
  'task_list',
  'task_watch_decision',
  'task_approve',
]);
/** 指挥岗：登记谁在当指挥、交出指挥岗；5 分钟没动静别人可接班。 */
export const COMMANDER_TOOL_NAMES = Object.freeze(['commander_take', 'commander_release']);
/** 谁都能用的：在用户的知识库里搜笔记、读原文；只读设置里选的知识目录，返回前先打码。 */
export const KNOWLEDGE_TOOL_NAMES = Object.freeze(['knowledge_search', 'knowledge_read']);
/**
 * 任务中心里辅助蜂群能做的：再看一遍任务卡、报卡住、报一声还在做，加上查知识库；看不到改任务的工具。
 * 领和交由派活替它做：说完一轮自动交、改了哪些文件由程序收，不靠模型自己报，弱模型也不会漏交、报错文件。
 */
export const EXECUTOR_TOOL_NAMES = Object.freeze([
  'task_card',
  'task_stuck',
  'task_renew',
  'task_heartbeat',
  'task_propose',
  ...KNOWLEDGE_TOOL_NAMES,
]);
/**
 * 管家群里的风才有的：读日志、跑体检、看成员收发、读设置，改设置和开关插件要用户在确认卡上批。
 * 名字对到管家插件的六个工具（BUTLER-001 到 006）；管家也能用资料库的搜笔记、读原文。
 */
const BUTLER_TOOLS = Object.freeze({
  butler_read_logs: 'BUTLER-001',
  butler_health_check: 'BUTLER-002',
  butler_acp_traffic: 'BUTLER-003',
  butler_read_setting: 'BUTLER-004',
  butler_change_setting: 'BUTLER-005',
  butler_toggle_plugin: 'BUTLER-006',
});
export const BUTLER_TOOL_NAMES = Object.freeze([
  ...Object.keys(BUTLER_TOOLS),
  ...KNOWLEDGE_TOOL_NAMES,
]);
/** 管家工具结果最多等这么久：体检要跑一会儿。 */
const BUTLER_WAIT_MS = 20_000;
const BUTLER_POLL_MS = 200;
/** task_wait 的默认值：最多等 20 分钟，15 分钟没动静先回来报可能卡住；每 15 秒查一次。 */
const WAIT_EVERY_MS = 15_000;
/**
 * 一次 task_wait 最多等这么久：调用方客户端有空闲超时（主助手那边 1800 秒没回包就掐掉），
 * 给得再大也在这之前回来报一声，调用方接着再等，不至于被掐掉什么都没拿到。
 */
const WAIT_CAP_MIN = 25;
/** task_wait 连续这么久一条回话都拿不到（风关着、管道不通）就带原因回来，不闷等到超时。 */
const WAIT_UNREACHABLE_MS = 3 * 60_000;
/** task_wait 期间多久回一次进度（调用方给了 progressToken 时发 notifications/progress）。 */
const WAIT_PROGRESS_EVERY_MS = 60_000;
const WAIT_MAX_MIN = 20;
/**
 * dispatch_task 送到后最多等这么久确认派活有了下落（派出、排队或失败）。任务中心里排着这件（点名派过、
 * 或这次新建的）就算有了下落，回「已派出、排队中」；派活和任务中心两边都一点痕迹没有才报失败。
 */
const DISPATCH_CONFIRM_MS = 20_000;
const DISPATCH_CONFIRM_EVERY_MS = 1000;
const WAIT_QUIET_MIN = 15;
/** task_events 的默认值：最多等 2 分钟，没有动静就回空清单。 */
const EVENTS_TIMEOUT_SEC = 120;
/** 这两个状态要连已结束的件一起看：广播里只带未结束的，按状态筛这些得先 lookup 取全量。 */
const FINISHED_STATUSES = Object.freeze(['accepted', 'cancelled']);

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
/** 不给角色时（主助手）列出的全部工具。 */
export const TOOL_NAMES = Object.freeze([
  ...LEGACY_TOOL_NAMES,
  ...WAIT_TOOL_NAMES,
  ...SCHEDULER_TOOL_NAMES,
  ...COMMANDER_TOOL_NAMES,
  ...KNOWLEDGE_TOOL_NAMES,
]);

const stringList = { type: 'array', items: { type: 'string' } };

const TASK_FIELDS = {
  title: { type: 'string', description: '一句话的标题' },
  goal: { type: 'string', description: '要做成什么样，做完怎么算成' },
  taskType: { type: 'string', description: '任务类型，用于统计，例如开发、调研、设计、验收' },
  steps: { ...stringList, description: '每一步做什么，最小那层写到文件和位置' },
  verify: { type: 'string', description: '怎么验：跑哪条命令、看什么结果' },
  writeScope: {
    ...stringList,
    description: '只许改的文件或目录（仓库里的相对路径）；只读的活不写',
  },
  readOnly: { type: 'boolean', description: '只读的活写 true，不改任何文件' },
  repoPath: {
    type: 'string',
    description: '在哪个仓库里做（绝对路径）；改代码的活会给辅助蜂群一份工作副本',
  },
  stopWhen: { type: 'string', description: '什么情况停下交回' },
  notes: { type: 'string', description: '补充：背景、要用的已有函数、别碰的地方' },
  dependsOn: { ...stringList, description: '要等哪几件通过才能做' },
  pinnedMember: { type: 'string', description: '点名给谁做；不写按派活规则挑' },
  sessionPolicy: {
    type: 'string',
    enum: ['auto', 'new', 'continue'],
    description:
      '做完前一件（dependsOn 里的）后怎么接这件：continue 接着用前一件的会话，上下文缓存还在；new 新开会话；auto（默认）读写同一批文件才接着用；前一件交回后静置超过缓存时长（风 12 小时、其余 1 小时）一律新开',
  },
  moreRounds: {
    type: 'boolean',
    description:
      '分组标了还有下一轮：下级全通过也不自动收，最后一轮做完用 task_edit 改回 false 才收',
  },
  heavy: {
    type: 'boolean',
    description:
      '这件会拉起整套界面跑测试或出包时写 true，派活一次只跑一件；只是谈到这类测试的写 false',
  },
  held: {
    type: 'boolean',
    description: '先记着不派：用户说现在不做时写 true；开工时 task_edit 改回 false',
  },
};

export const TOOLS = [
  {
    name: 'dispatch_task',
    title: '派活',
    description:
      '把一张任务卡派给成员；派活前的口吻检查在应用侧完成。回执 status 是 dispatched（派出了）或 queued（已派出、排队中：在任务中心排着，有名额就起会话，别再派一次）时，都调 task_wait 等交回，不用另起等待命令：交回来了它会带着状态和正文叫醒你。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string' },
        taskId: { type: 'string' },
        groupId: { type: 'string' },
        memberId: { type: 'string' },
        sessionId: { type: 'string' },
        logFile: { type: 'string' },
        pidFile: { type: 'string' },
      },
      required: ['title', 'text'],
    },
  },
  {
    name: 'query_task',
    title: '查任务',
    description: '查共享任务中心的任务、决策门与用量汇总。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        idempotencyKey: {
          type: 'string',
          description: '写命令超时回包里带的请求号；原样带回重试，任务中心不会重复执行',
        },
      },
    },
  },
  {
    name: 'send_group_message',
    title: '发群消息',
    description: '把一条主助手消息写进指定群会话的时间线。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        text: { type: 'string' },
        groupId: { type: 'string' },
      },
      required: ['sessionId', 'text'],
    },
  },
  {
    name: 'task_wait',
    title: '等交回',
    description:
      '派完活调它等交回，不用另起等待命令：每 15 秒查一次任务状态，变成待验收、已通过、卡住、失联或放回队里（派活编号有了结果也一样）就立刻回来，告诉你状态和交回正文。成员起不来、会话崩、换人（失败每多一条）也当场回来，带上新的失败原因、哪个成员和换没换人。会话进程退出、疑似卡死、没进展也当场回来，带上事件原文、正在做什么和做了多久；同一条没进展只报一次。超过 maxMinutes（默认 20，最多 25）回来报当前状态和最近一次动静；最近一次动静（事件、进展、任务更新）早于 quietMinutes（默认 15）分钟就先回来报「可能卡住」；连续 3 分钟拿不到风的回话（风关着、管道不通）也先回来报。调用时带 progressToken 会每分钟收到一条进度。在 Claude Code 里调用会一直占住这一轮、不会转到后台，等的时候做不了别的；在那里 maxMinutes 建议不超过 1.8，没回来就接着再调。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: {
          type: 'string',
          description: '任务中心编号，或 dispatch_task 返回的派活编号',
        },
        maxMinutes: {
          type: 'number',
          minimum: 1,
          maximum: 120,
          description: '最多等几分钟，默认 20',
        },
        quietMinutes: {
          type: 'number',
          minimum: 1,
          maximum: 120,
          description: '多久没动静就提前回来报可能卡住，默认 15',
        },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'task_wait_batch',
    title: '一批一起等',
    description:
      '一批在做的活一起等：把几件派出去的活一次挂上，不用一件件调 task_wait，也不用另起等待命令。只在三种时候回来：这一批在做的全交回了；有未决决策门要你本人拍板；有件处理不了的失败（失败到最终）。派出、排队、进行中、单件交回、卡住还没到最终都只记不退，不叫醒你；超过 maxMinutes（默认 20）到点也会回来报这一批到哪了。回来带的是和 wait.mjs --batch 一样的清单：每件的状态、提交号、交回路径，以及为什么叫醒你。在 Claude Code 里调用会一直占住这一轮、不会转到后台，等的时候做不了别的；在那里 maxMinutes 建议不超过 1.8，没回来就接着再调。',
    inputSchema: {
      type: 'object',
      properties: {
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description: '一起等的任务中心编号或派活返回的编号；重复的只等一次',
        },
        maxMinutes: {
          type: 'number',
          minimum: 1,
          maximum: 120,
          description: '最多等几分钟，默认 20',
        },
      },
      required: ['taskIds'],
    },
  },
  {
    name: 'task_events',
    title: '等要紧动静',
    description:
      '挂着等任务中心推来的要紧动静：有活交回、卡住、失联、换人、出错就立刻回来报事件正文；没有就一直等，等到超时回一份空清单。可给 taskIds 只听这几件，timeoutSeconds 指定最多等几秒。在 Claude Code 里调用会一直占住这一轮、不会转到后台，等的时候做不了别的；在那里 timeoutSeconds 建议不超过 108，没回来就接着再调。',
    inputSchema: {
      type: 'object',
      properties: {
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description: '只听这几件：填任务中心编号；不填就听全部',
        },
        timeoutSeconds: {
          type: 'number',
          minimum: 1,
          description: '最多等几秒，默认 120',
        },
      },
    },
  },
  {
    name: 'task_publish',
    title: '发布任务',
    description:
      '在任务中心发布一件任务；给 parentId 就是拆成它的下级。有下级的上级写 container: true，只当分组。任务中心不自动派：发布的只排队，用户让现在就做时写 dispatchNow: true，或之后用 dispatch_task 带编号点名派；用户也能在任务中心点「派出」。',
    inputSchema: {
      type: 'object',
      properties: {
        ...TASK_FIELDS,
        parentId: { type: 'string', description: '上级任务编号' },
        container: { type: 'boolean', description: '只当分组、下面再拆，不领不做' },
        dispatchNow: {
          type: 'boolean',
          description:
            '发布后就派出：用户让现在就做时写 true，派活按空位派给成员；不写只排队，等你或用户点名派',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'task_start',
    title: '我来做',
    description:
      '主助手自己动手做一件前先调它：标成「在做」并写明是谁，别的成员就不会再领它，也领不到写范围撞上的活。做的过程中再调一次带 note 报进展（4 小时不报算失联）；做完用 task_accept 带 note 打勾，做不下去用 task_reassign 放回队里。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        who: { type: 'string', description: '谁在做；不填按调用方身份自动填' },
        note: { type: 'string', description: '这次做到哪、接下来做什么' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'task_edit',
    title: '改任务',
    description:
      '改一件还没通过的任务，版本加一；正在做的会按新版本退回补做，所以要写一句改了什么。卡住、待重排、失联的改完自动放回队里。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        changes: { type: 'object', properties: TASK_FIELDS },
        note: { type: 'string', description: '改了什么、为什么，会原样告诉辅助蜂群' },
      },
      required: ['taskId', 'changes', 'note'],
    },
  },
  {
    name: 'task_cancel',
    title: '取消任务',
    description: '改动大到前面白做时取消，连下级一起，放开占着的文件；要写原因。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, reason: { type: 'string' } },
      required: ['taskId', 'reason'],
    },
  },
  {
    name: 'task_accept',
    title: '验收通过',
    description: '交上来的验过了就通过；有工作副本的会自动并回原来的分支，有冲突留给用户定。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, note: { type: 'string' } },
      required: ['taskId'],
    },
  },
  {
    name: 'task_reject',
    title: '退回',
    description: '验收没过：退回原人原会话改，附上没过的检查输出；退回满两次就等你换人或拆细。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        reason: { type: 'string', description: '哪里没过' },
        output: { type: 'string', description: '没过的检查输出原文' },
      },
      required: ['taskId', 'reason'],
    },
  },
  {
    name: 'task_reassign',
    title: '换人',
    description:
      '卡住、待重排、失联的放回队里，可以点名换给谁；主助手自己接了又做不下去的，也用它放回去。中断了的件（风或电脑中途关掉过，排队原因以「中断了：」开头）用它选接着做，原工作副本接着用；要丢掉用 task_cancel，副本一起删。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, memberId: { type: 'string' } },
      required: ['taskId'],
    },
  },
  {
    name: 'task_list',
    title: '看任务中心',
    description:
      '列出任务中心的任务：按状态、上级、执行人、更新时间筛选，用 limit/cursor 翻页。默认只回摘要（编号、标题、状态、版本、执行人、排队原因），要连提交内容、验收结果一起看传 detail: full。',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description:
            '只看这个状态的，三种叫法都认：英文键（open/claimed/submitted/accepted/stuck/replan/lost/cancelled）、界面叫法（排队中/进行中/待验收/已完成/卡住/待重排/失联/已取消）、方案叫法（待领/在做/已交/通过/要重排/作废）',
        },
        parentId: { type: 'string', description: '只看这个上级任务编号下的下级' },
        memberId: { type: 'string', description: '只看这个执行人接的任务（按执行人筛）' },
        updatedAfter: {
          type: 'number',
          description: '只看这个毫秒时间戳之后更新过的任务',
        },
        limit: { type: 'number', description: '一页最多回几条，默认 50' },
        cursor: { type: 'string', description: '上一页返回的 nextCursor，翻下一页时带上' },
        detail: {
          type: 'string',
          enum: ['summary', 'full'],
          description:
            'summary（默认）只回编号、标题、状态、版本、执行人、排队原因；full 才带 submission、review',
        },
      },
    },
  },
  {
    name: 'task_watch_decision',
    title: '看门狗处置',
    description:
      '看门狗只报预警不替你收进程：收到 watch_alert 后用它定夺。continue 接着做并顺延重复提醒（extendMs 默认 10 分钟），stop_command 只停命令，stop_session 停会话；retry_request 只重问这一次（首包后断流、首包等太久时用），中止当前请求原样重发，会话和已读内容都留着；guidance 写给人看的下一步，停会话可带 requeue 放回去重排，reason 写处置理由。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '报预警的任务编号' },
        decision: {
          type: 'string',
          enum: ['continue', 'stop_command', 'stop_session', 'retry_request'],
          description:
            'continue 接着做；stop_command 停命令；stop_session 停会话；retry_request 只重问这一次（首包后断流、首包等太久）',
        },
        extendMs: {
          type: 'number',
          minimum: 1,
          description: 'continue 的顺延毫秒数，默认 10 分钟',
        },
        guidance: { type: 'string', description: '给成员的下一步交代' },
        requeue: { type: 'boolean', description: '停会话时放回去重排；默认不放' },
        reason: { type: 'string', description: '为什么这么处置' },
      },
      required: ['taskId', 'decision'],
    },
  },
  {
    name: 'task_card',
    title: '看任务卡',
    description:
      '再看一遍手上这件的任务卡：要改哪些文件、每一步、怎么验。记不清时用，不改任何东西。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'task_stuck',
    title: '报卡住',
    description:
      '做不下去（缺信息、非得改范围以外的文件、步骤和实际对不上）就交回调度，写清卡在哪，然后停下。',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string', description: '卡在哪、缺什么' } },
      required: ['reason'],
    },
  },
  {
    name: 'task_renew',
    title: '报一声还在做',
    description: '活要做很久、一时没有输出时报一声，免得被当成失联；可顺带说一句做到哪了。',
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string', description: '做到哪了，一句话' } },
    },
  },
  {
    name: 'task_heartbeat',
    title: '报平安',
    description:
      '会话里的计时器每 30 秒叫一次，证明进程还在；顺带写正在做什么、做了多久、这一步自带的超时和进程编号。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务编号；辅助蜂群可不填，按会话认' },
        doing: { type: 'string', description: '正在做什么，一句话' },
        doingSince: { type: 'number', description: '这一步从什么时候开始（毫秒时间戳）' },
        doingTimeoutMs: { type: 'number', description: '这一步自带的超时，毫秒；没给按 10 分钟' },
        pid: { type: ['number', 'string'], description: '会话进程编号' },
      },
    },
  },
  {
    name: 'task_process_exited',
    title: '报会话进程退出',
    description:
      '派活程序或调度看到会话进程退了就报：还在做的当场标失联、放开文件，记下退出原因和会话记录最后几行；已经交了的不动。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务编号' },
        reason: { type: 'string', description: '退出原因，一句话' },
        tail: { type: 'string', description: '会话记录最后几行，最多留 600 字' },
      },
      required: ['taskId', 'reason'],
    },
  },
  {
    name: 'task_propose',
    title: '递方案',
    description: '把想到该做的事递进任务中心，等主助手点头才会被领。',
    inputSchema: {
      type: 'object',
      properties: {
        ...TASK_FIELDS,
        parentId: { type: 'string', description: '上级任务编号' },
      },
      required: ['title'],
    },
  },
  {
    name: 'task_approve',
    title: '点头方案',
    description: '同意成员递上来的方案，之后能被领。',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
    },
  },
  {
    name: 'commander_take',
    title: '登记当指挥',
    description:
      '登记当指挥：空岗、或原指挥 5 分钟没动静才接得住；确要接管传 force:true。在岗记录一律按本机身份记（不填 who 就是本机身份），当上指挥后，调任何调度工具都会自动刷新在岗时间。',
    inputSchema: {
      type: 'object',
      properties: {
        who: {
          type: 'string',
          description: '可以不填；填了也只当备注，在岗记录照样按本机身份记，回执里会说一句',
        },
        force: { type: 'boolean', description: '原指挥还在岗时强行接管，传 true' },
      },
    },
  },
  {
    name: 'commander_release',
    title: '交出指挥岗',
    description: '交出指挥岗，让别人能接；可传 who 只认这个人交出，不传就放掉当前在岗的。',
    inputSchema: {
      type: 'object',
      properties: {
        who: { type: 'string', description: '交出的人；填了就只认这个人交，不填就放掉当前在岗的' },
      },
    },
  },
  {
    name: 'knowledge_search',
    title: '搜索笔记',
    description:
      '在用户的知识库里按问题找相关段落，范围包括记忆仓库、术语表、docs/代码结构、docs/机制和用户资料，按字面和按意思一起找，返回出处和行号；记忆仓库和这些文档一次搜就能一起找到。可用 dir 只看某个目录及子目录、heading 只看标题路径包含这段文字的段落、tags 只看笔记 frontmatter tags 里同时带这些标签的段落；每条结果附 dir、titlePath、tags，作废和归档的排后面。动手前查有没有现成的规矩、做法和踩过的坑时用；只读，不改任何东西。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '想查什么，用一句话问' },
        limit: { type: 'integer', minimum: 1, maximum: 10, description: '要几段，默认 5' },
        dir: {
          type: 'string',
          maxLength: 200,
          description: '只看这个目录及子目录，填资料文件夹里的相对目录，例如 项目/规则',
        },
        heading: {
          type: 'string',
          maxLength: 200,
          description: '只看标题路径里包含这段文字的段落，例如 审批',
        },
        tags: {
          type: 'array',
          items: { type: 'string', maxLength: 64 },
          maxItems: 20,
          description: '只看笔记 frontmatter tags 里同时带这些标签的段落',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'knowledge_read',
    title: '读原文',
    description:
      '照搜索笔记返回的 file 读那篇笔记的原文，可以只读几行；一次最多 300 行，没读完会给 nextStartLine，从那行接着读。只读，不改任何东西。',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '搜索笔记返回的 file，原样填' },
        startLine: { type: 'integer', minimum: 1, description: '从第几行读，默认第 1 行' },
        endLine: { type: 'integer', minimum: 1, description: '读到第几行，默认读到一次的上限' },
      },
      required: ['file'],
    },
  },
  {
    name: 'butler_read_logs',
    title: '读运行日志',
    description: '读风最新一份运行日志的末尾 200 行（密钥已打码）。查风为什么出错时先看这个。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'butler_health_check',
    title: '跑体检',
    description: '把风的体检跑一遍：每个成员的命令行装没装、登没登录、能不能干活，结果逐条给。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'butler_acp_traffic',
    title: '看成员收发',
    description: '读最近 50 条成员收发记录，看成员卡在哪一步、报了什么错。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'butler_read_setting',
    title: '读一项设置',
    description: '读风的一项设置的当前值；只认管家清单里的设置。',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: '设置项的键' } },
      required: ['key'],
    },
  },
  {
    name: 'butler_change_setting',
    title: '改一项设置',
    description:
      '改风的一项设置：先在这段会话里放一张确认卡等用户批，批了才生效。调完不要说已经改好，等用户批。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '设置项的键' },
        value: { description: '要改成的值' },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'butler_toggle_plugin',
    title: '开关一个插件',
    description:
      '开或关风的一个插件：先放一张确认卡等用户批，批了立即生效；基础插件关不掉。调完不要说已经改好。',
    inputSchema: {
      type: 'object',
      properties: {
        pluginId: { type: 'string', description: '插件编号' },
        enabled: { type: 'boolean', description: '开是 true，关是 false' },
      },
      required: ['pluginId', 'enabled'],
    },
  },
];

/** 筛选只收白名单字段：文字、长度有限，不许 .. 和绝对路径。 */
const FILTER_LIMITS = Object.freeze({ dir: 200, heading: 200, tag: 64, tags: 20 });
const FILTER_ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\\\\|[\\/]|[a-zA-Z][a-zA-Z\d+.-]*:)/u;
const FILTER_DOT_DOT = /(?:^|[\\/])\.\.(?:[\\/]|$)/u;
function filterText(value, label, maximum) {
  if (typeof value !== 'string') return { error: label + '筛选要填文字' };
  const text = value.trim();
  if (text === '') return { text: '' };
  if (Array.from(text).length > maximum)
    return { error: label + '筛选太长，最多 ' + maximum + ' 个字' };
  if ([...text].some((char) => (char.codePointAt(0) ?? 0) < 32 || char.codePointAt(0) === 127)) {
    return { error: label + '筛选不能带控制字符' };
  }
  if (FILTER_DOT_DOT.test(text) || FILTER_ABSOLUTE.test(text)) {
    return { error: label + '筛选不许填 .. 或完整电脑路径' };
  }
  return { text };
}
/** 只把合格的 dir、heading、tags 放进命令；没填就不带这几个键。 */
function searchFilterFields(args) {
  const filters = {};
  for (const [key, label] of [
    ['dir', '目录'],
    ['heading', '标题'],
  ]) {
    if (args[key] === undefined) continue;
    const parsed = filterText(args[key], label, FILTER_LIMITS[key]);
    if (parsed.error !== undefined) return { error: parsed.error };
    if (parsed.text !== '') filters[key] = parsed.text;
  }
  if (args['tags'] !== undefined) {
    const values = args['tags'];
    if (!Array.isArray(values)) return { error: '标签筛选要填一组文字' };
    if (values.length > FILTER_LIMITS.tags) {
      return { error: '标签筛选最多 ' + FILTER_LIMITS.tags + ' 个' };
    }
    const tags = [];
    for (const value of values) {
      const parsed = filterText(value, '标签', FILTER_LIMITS.tag);
      if (parsed.error !== undefined) return { error: parsed.error };
      if (parsed.text === '') return { error: '标签筛选不能是空文字' };
      if (!tags.includes(parsed.text)) tags.push(parsed.text);
    }
    if (tags.length > 0) filters.tags = tags;
  }
  return { filters };
}

/** 工具参数换成发给外壳的知识库命令；缺参数给人话原因。 */
function knowledgeCommandFor(name, args) {
  const line = (key) => (Number.isInteger(args[key]) && args[key] >= 1 ? { [key]: args[key] } : {});
  if (name === 'knowledge_search') {
    const question = typeof args['question'] === 'string' ? args['question'].trim() : '';
    if (question === '') return { error: '搜索笔记要给 question：想查什么，用一句话问' };
    const limit = Number.isInteger(args['limit'])
      ? Math.min(Math.max(args['limit'], 1), 10)
      : undefined;
    const built = searchFilterFields(args);
    if (built.error !== undefined) return { error: built.error };
    return {
      command: {
        type: 'knowledge',
        op: 'search',
        question,
        ...(limit === undefined ? {} : { limit }),
        ...built.filters,
      },
    };
  }
  const file = typeof args['file'] === 'string' ? args['file'].trim() : '';
  if (file === '') return { error: '读原文要给 file：照搜索笔记返回的 file 原样填' };
  return {
    command: { type: 'knowledge', op: 'read', file, ...line('startLine'), ...line('endLine') },
  };
}

const CENTER_ACTIONS = {
  task_publish: 'publish',
  task_start: 'startBySelf',
  task_edit: 'edit',
  task_cancel: 'cancel',
  task_accept: 'accept',
  task_reject: 'reject',
  task_reassign: 'reassign',
  task_list: 'state',
  task_card: 'current',
  task_stuck: 'stuck',
  task_renew: 'renew',
  task_heartbeat: 'heartbeat',
  task_process_exited: 'processExited',
  task_watch_decision: 'watchDecision',
  task_propose: 'propose',
  task_approve: 'approveProposal',
  commander_take: 'commanderTake',
  commander_release: 'commanderRelease',
};

/** 会改任务中心的写工具：它们超时后回「可能已生效 + 请求号」，不当成失败。 */
const WRITE_CENTER_NAMES = new Set([
  'task_publish',
  'task_edit',
  'task_accept',
  'task_reject',
  'task_reassign',
  'task_cancel',
  'task_start',
  // 服务端 IDEMPOTENT_ACTIONS 里还有 propose / approveProposal 两路，漏了它们超时就变成普通失败，
  // 重试会把同一次提意见 / 同一次批准做两遍。
  'task_propose',
  'task_approve',
]);

/** 某个工具名是不是会改任务中心的写工具（单测和排障用，避免把名单抄第二份）。 */
export function isWriteCenterTool(name) {
  return WRITE_CENTER_NAMES.has(name);
}

/** 管道报的是不是「命令已送出、基座没回话」这类写超时。 */
function isWriteTimeout(error) {
  return (
    (isRecord(error) && error['writeTimeout'] === true) ||
    (error instanceof Error && error.message.includes('可能已经生效'))
  );
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textValue(value) {
  return typeof value === 'string' ? value : '';
}

/** 预警里的命令可能是数组，也可能是敲命令的那个人写的一串。 */
function commandTextOf(value) {
  if (Array.isArray(value))
    return value
      .map((item) => textValue(item))
      .filter((item) => item !== '')
      .join(' ');
  return textValue(value);
}

/** watch_alert 的现场：任务号、预警类型、卡住原因、命令、尾输出都带齐，不让上级回头再查一趟。 */
function watchAlertSummaryOf({ frame = null, task = null, event = null, now = 0 } = {}) {
  const payload = isRecord(frame?.payload) ? frame.payload : {};
  const claimAlert = isRecord(task?.claim?.watchAlert) ? task.claim.watchAlert : {};
  const recorded = isRecord(event) ? event : {};
  const frameKind = textValue(payload['kind']) === 'watch_alert' ? '' : textValue(payload['kind']);
  const atValue = payload['at'] ?? recorded['at'] ?? claimAlert['notifiedAt'] ?? now;
  return {
    taskId: textValue(payload['taskId']) || textValue(recorded['taskId']) || textValue(task?.id),
    kind: textValue(payload['alertKind']) || textValue(claimAlert['kind']) || frameKind || 'watch',
    reason:
      textValue(payload['reason']) ||
      textValue(claimAlert['reason']) ||
      textValue(task?.stuckReason) ||
      '没报原因',
    detail:
      textValue(payload['detail']) ||
      textValue(payload['message']) ||
      textValue(claimAlert['detail']) ||
      textValue(recorded['text']) ||
      '看门狗预警，请上级定夺',
    stuckReason:
      textValue(payload['stuckReason']) ||
      textValue(task?.stuckReason) ||
      textValue(claimAlert['reason']),
    command: commandTextOf(payload['command'] ?? claimAlert['command']),
    tailOutput: textValue(payload['tailOutput'] ?? claimAlert['tailOutput']),
    at: typeof atValue === 'number' ? new Date(atValue).toISOString() : textValue(atValue),
  };
}

function watchAlertLine(alert) {
  const parts = [
    '预警：任务 ' + (alert.taskId || '未知'),
    '类型 ' + (alert.kind || 'watch'),
    '原因 ' + (alert.reason || alert.stuckReason || '没报原因'),
    '命令 ' + (alert.command || '没记录'),
    '尾输出 ' + (alert.tailOutput || '没记录'),
  ];
  if (alert.stuckReason !== '') parts.push('卡住原因 ' + alert.stuckReason);
  return parts.join('，') + (alert.detail ? '\n现场：' + alert.detail : '');
}

function isWatchAlertFrame(frame) {
  return (
    isRecord(frame) &&
    (frame.push === 'watch_alert' ||
      (frame.push === 'dispatch_notice' &&
        isRecord(frame.payload) &&
        textValue(frame.payload['kind']) === 'watch_alert'))
  );
}

/** 从任务中心状态快照里挑一条没报过的 watch_alert，最新的优先。 */
function watchAlertFromCenter(center, taskIds, seen, now) {
  const wanted = taskIds.length === 0 ? null : new Set(taskIds);
  const tasks = Array.isArray(center?.tasks) ? center.tasks : [];
  const tasksById = new Map(
    tasks
      .filter((task) => isRecord(task) && typeof task.id === 'string')
      .map((task) => [task.id, task]),
  );
  const events = Array.isArray(center?.events) ? center.events : [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!isRecord(event) || event.kind !== 'watch_alert') continue;
    const taskId = textValue(event.taskId);
    if (wanted !== null && !wanted.has(taskId)) continue;
    const key = [taskId, textValue(event.kind), event.at, textValue(event.text)].join('|');
    if (seen.has(key)) continue;
    if (typeof seen.add === 'function') seen.add(key);
    else seen.set(key, true);
    return watchAlertSummaryOf({ task: tasksById.get(taskId) ?? null, event, now });
  }
  return null;
}

/** 从任务中心状态快照里读在岗记录，回给调度工具一句人话；没有就是空岗。 */
function onDutyOf(center) {
  const rec =
    isRecord(center?.commander) &&
    typeof center.commander['who'] === 'string' &&
    center.commander['who'] !== ''
      ? center.commander
      : null;
  return {
    commander:
      rec === null
        ? null
        : {
            who: rec['who'],
            since: Number(rec['since']) || 0,
            lastBeatAt: Number(rec['lastBeatAt']) || 0,
            ...(typeof rec['idle'] === 'boolean' ? { idle: rec['idle'] } : {}),
          },
    note: rec === null ? '现在没人在当指挥' : `现在由 ${rec['who']} 当指挥`,
  };
}

function fail(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function toolResult(value, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    isError,
  };
}

/** 参数校验：按工具自己的 inputSchema 查必填、类型、枚举、数组元素和认不得的字段，问题逐条写清该怎么写。 */
const TYPE_LABELS = Object.freeze({
  string: '字符串',
  number: '数字',
  integer: '整数',
  boolean: 'true/false',
  object: '对象',
  array: '数组',
});
/** task_edit 的 changes 里另认 order（任务中心的排序位，见 center.mjs 的可改字段表）。 */
const EDIT_CHANGES_EXTRA_FIELDS = Object.freeze(['order']);
/**
 * 自己有逐字段校验的工具：知识库、管家。
 * 它们的报错文案已在用（例如筛选不合格），通用校验不再插一道，免得同一个错误有两种说法。
 */
const SELF_CHECKED_TOOL_NAMES = Object.freeze([...KNOWLEDGE_TOOL_NAMES, ...BUTLER_TOOL_NAMES]);

function schemaTypes(schema) {
  const declared = isRecord(schema) ? schema.type : undefined;
  if (Array.isArray(declared)) return declared;
  return typeof declared === 'string' ? [declared] : [];
}

function valueType(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** 说清现在给的是什么，例如 字符串「甲」、数字 3、数组。 */
function valueText(value) {
  const type = valueType(value);
  if (type === 'string') return `字符串「${value}」`;
  if (type === 'integer' || type === 'number') return `数字 ${String(value)}`;
  if (type === 'boolean') return String(value);
  if (type === 'array') return '数组';
  if (type === 'null') return 'null';
  return '对象';
}

function typeMatches(type, value) {
  const actual = valueType(value);
  if (type === 'number') return actual === 'number' || actual === 'integer';
  return type === actual;
}

/** 这个字段该写成什么样：类型名带一个例子，例如 steps 要写成数组，每一项是字符串，例如 ["…"]。 */
function writeItText(field, schema) {
  const types = schemaTypes(schema);
  if (types.length === 0) return `${field} 要填上`;
  const names = types.map((type) => TYPE_LABELS[type] ?? type);
  if (types.length === 1 && types[0] === 'array') {
    const item = TYPE_LABELS[schemaTypes(schema.items)[0]] ?? '值';
    return `${field} 要写成数组，每一项是${item}，例如 ["…"]`;
  }
  if (types.length === 1 && types[0] === 'object' && isRecord(schema.properties)) {
    const keys = Object.keys(schema.properties).slice(0, 3);
    const example = keys.length === 0 ? '{}' : `{ ${keys.map((key) => `${key}: …`).join(', ')} }`;
    return `${field} 要写成对象，例如 ${example}`;
  }
  return `${field} 要写成${names.join(' 或 ')}`;
}

/** 查一个字段的值：类型、枚举、数值上下限、字符串长度、数组条数、数组元素、对象里的必填和认不得的键，一层层看下去。 */
function checkValueText(field, schema, value) {
  const types = schemaTypes(schema);
  if (types.length > 0 && !types.some((type) => typeMatches(type, value))) {
    return `${writeItText(field, schema)}，现在给的是${valueText(value)}`;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    const allowed = schema.enum.map((item) => String(item)).join(' / ');
    return `${field} 只能填 ${allowed}，现在给的是${valueText(value)}`;
  }
  // 按工具自己声明的范围查：越界当场说清允许的范围，不再悄悄按默认值跑。
  if (
    typeof value === 'number' &&
    (typeof schema.minimum === 'number' || typeof schema.maximum === 'number')
  ) {
    const belowMin = typeof schema.minimum === 'number' && value < schema.minimum;
    const aboveMax = typeof schema.maximum === 'number' && value > schema.maximum;
    if (belowMin || aboveMax) {
      const range =
        typeof schema.minimum === 'number' && typeof schema.maximum === 'number'
          ? `${schema.minimum} 到 ${schema.maximum} 之间`
          : typeof schema.minimum === 'number'
            ? `不小于 ${schema.minimum}`
            : `不超过 ${schema.maximum}`;
      return `${field} 要填 ${range}，现在给的是${valueText(value)}`;
    }
  }
  if (typeof value === 'string' && typeof schema.maxLength === 'number') {
    const length = Array.from(value).length;
    if (length > schema.maxLength) {
      return `${field} 最多 ${schema.maxLength} 个字，现在给的是 ${length} 个字`;
    }
  }
  if (
    Array.isArray(value) &&
    typeof schema.maxItems === 'number' &&
    value.length > schema.maxItems
  ) {
    return `${field} 最多 ${schema.maxItems} 项，现在给的是 ${value.length} 项`;
  }
  if (Array.isArray(value) && isRecord(schema.items)) {
    for (const [index, item] of value.entries()) {
      const problem = checkValueText(`${field}[${index}]`, schema.items, item);
      if (problem !== '') return problem;
    }
  }
  if (isRecord(value) && isRecord(schema.properties)) {
    const nestedRequired = Array.isArray(schema.required) ? schema.required : [];
    for (const key of nestedRequired) {
      if (value[key] === undefined) {
        return `${field} 里缺 ${key}：${writeItText(`${field}.${key}`, schema.properties[key])}`;
      }
    }
    const known = Object.keys(schema.properties);
    const extra = field === 'changes' ? [...EDIT_CHANGES_EXTRA_FIELDS] : [];
    for (const [key, nested] of Object.entries(value)) {
      if (nested === undefined) continue;
      if (!known.includes(key) && !extra.includes(key)) {
        return `${field} 里不认 ${key}；能填的是 ${[...known, ...extra].join('、')}`;
      }
      if (known.includes(key)) {
        const problem = checkValueText(`${field}.${key}`, schema.properties[key], nested);
        if (problem !== '') return problem;
      }
    }
  }
  return '';
}

/** 校验一次 tools/call 的参数：有问题的字段逐条写清该怎么写；全都对得上回空串。离线桥（offline.mjs）复用它，离线也先拦不合法参数。 */
export function checkToolArgs(name, args) {
  if (SELF_CHECKED_TOOL_NAMES.includes(name)) return '';
  const tool = TOOLS.find((item) => item.name === name);
  const schema = isRecord(tool?.inputSchema) ? tool.inputSchema : null;
  if (schema === null || !isRecord(schema.properties)) return '';
  const properties = schema.properties;
  const known = Object.keys(properties);
  const problems = [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of required) {
    if (args[field] === undefined)
      problems.push(`缺 ${field}：${writeItText(field, properties[field])}`);
  }
  const changesFields =
    name === 'task_edit' && isRecord(properties.changes) && isRecord(properties.changes.properties)
      ? Object.keys(properties.changes.properties)
      : [];
  for (const [field, value] of Object.entries(args)) {
    if (value === undefined) continue;
    // __commanderBeatWho 是调度工具顺带刷在岗动静的内部标记，不是给人填的参数：不校验、也不挡。
    // idempotencyKey / requestId 是写命令超时回包带出来、调用方原样带回的重试号，各工具都收
    //（超时文案里写 requestId，schema 里写 idempotencyKey，两个名字都认）。
    if (field === '__commanderBeatWho' || field === 'idempotencyKey' || field === 'requestId') {
      continue;
    }
    const fieldSchema = properties[field];
    if (!isRecord(fieldSchema)) {
      problems.push(
        changesFields.includes(field)
          ? `${field} 要改的字段放进 changes 里：写成 changes: { ${field}: … }；${name} 外层只收 ${known.join('、')}`
          : `${name} 不认 ${field}；它只收 ${known.join('、')}`,
      );
      continue;
    }
    const problem = checkValueText(field, fieldSchema, value);
    if (problem !== '') problems.push(problem);
  }
  return problems.join('；');
}

export function toolNamesFor(role, options = {}) {
  const base = role === 'executor' ? EXECUTOR_TOOL_NAMES : TOOL_NAMES;
  // 主脑名单本来就含资料库两件；管家名单也含它们，合起来要去重。
  return options.butler === true ? [...new Set([...base, ...BUTLER_TOOL_NAMES])] : base;
}

/** 请求编号两个名字都认：schema 里叫 idempotencyKey，超时文案里叫 requestId。 */
function pickRequestId(args) {
  for (const name of ['idempotencyKey', 'requestId']) {
    const value = args[name];
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
}

/** 管家状态里按请求编号认领这一次的工具结果。 */
function butlerResultOf(reply, requestId) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const butler = states['butler/state'];
  const results = Array.isArray(butler?.state?.toolResults) ? butler.state.toolResults : [];
  return results.find((item) => isRecord(item) && item.requestId === requestId) ?? null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 派活方那段群对话的编号：调用方带了就用它，没带就用起 MCP 服务时的；都没有给空串。 */
function requesterConversationOf(args, conversationId) {
  const fromCaller =
    typeof args['requesterConversationId'] === 'string' && args['requesterConversationId'] !== ''
      ? args['requesterConversationId']
      : typeof args['conversationId'] === 'string' && args['conversationId'] !== ''
        ? args['conversationId']
        : '';
  if (fromCaller !== '') return fromCaller;
  return typeof conversationId === 'string' ? conversationId : '';
}

function commandFor(name, args, conversationId) {
  if (name === 'dispatch_task') {
    const payload = { op: 'dispatch', ...args };
    if (!Array.isArray(payload['memberIds']) && typeof args['memberId'] === 'string') {
      payload['memberIds'] = [args['memberId']];
    }
    // 调用方没自己带派活方会话时，用起 MCP 服务时的 conversationId 补上；没有就不带。
    const requester = requesterConversationOf(args, conversationId);
    if (requester !== '') {
      payload['requesterConversationId'] = requester;
    }
    return {
      pluginId: 'dispatch',
      event: 'dispatch/command',
      payload,
    };
  }
  if (name === 'query_task') {
    return {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state', ...args },
    };
  }
  return {
    pluginId: 'groups',
    event: 'groups/command',
    payload: { op: 'message', at: Date.now(), memberId: 'main-brain', ...args },
  };
}

/** 回包里的任务中心快照：没有就当 null。 */
function centerOfReply(reply) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const board = states['task-board/state'];
  return isRecord(board?.state?.center) ? board.state.center : null;
}

/** 某条回执是不是这一次的：请求编号对上才算，空编号不算。 */
function receiptOf(value, requestId) {
  return isRecord(value) && requestId !== '' && value.requestId === requestId ? value : null;
}

/** 攒下的回执只留最近这些条：回执只在这一阵并发里认领用，不必长留。 */
const RECEIPT_SLOTS_LIMIT = 32;

/**
 * 任务中心的动作发给任务中心服务，带上请求编号；回来的状态快照里按编号认出这一次的结果。
 * 服务端能在 results[requestId] 里分槽留回执时各取各的；只留 lastResult 的老服务端靠排队，
 * 排过队还认不到就翻这条连接攒下的回执，不把别人那条当成自己的。
 */
function centerResultOf(reply, requestId, receipts) {
  const center = centerOfReply(reply);
  const slots = isRecord(center?.results) ? center.results : null;
  const slot = slots === null ? null : receiptOf(slots[requestId], requestId);
  if (slot !== null) return { center, result: slot };
  const last = receiptOf(center?.lastResult, requestId);
  if (last !== null) return { center, result: last };
  const kept = receipts === undefined ? null : receiptOf(receipts.get(requestId), requestId);
  return { center, result: kept };
}

/** 每次回包把里面的回执按请求编号收起来：多槽 results 里那份、lastResult 那份都收。 */
function absorbReceipts(center, receipts) {
  if (!isRecord(center)) return;
  const slots = isRecord(center.results) ? center.results : null;
  if (slots !== null) {
    for (const [requestId, receipt] of Object.entries(slots)) {
      if (receiptOf(receipt, requestId) !== null) receipts.set(requestId, receipt);
    }
  }
  const last = center.lastResult;
  if (isRecord(last) && typeof last.requestId === 'string' && last.requestId !== '') {
    receipts.set(last.requestId, last);
  }
  while (receipts.size > RECEIPT_SLOTS_LIMIT) {
    const oldest = receipts.keys().next();
    if (oldest.done === true) break;
    receipts.delete(oldest.value);
  }
}

/**
 * 任务状态的叫法只取一次状态机那份：界面叫法（STATUS_LABELS）、方案叫法（STATUS_ALIASES）
 * 和反查（statusKeyOf）都在状态机里，这里不另记一份。
 */
let statusNamingPromise = null;
async function statusNamingOf() {
  if (statusNamingPromise === null) {
    statusNamingPromise = import('../../task-board/center.mjs').then((mod) => ({
      labels: mod.STATUS_LABELS ?? null,
      keyOf: typeof mod.statusKeyOf === 'function' ? mod.statusKeyOf : null,
    }));
  }
  return statusNamingPromise;
}

/** task_list 的 status 参数：英文键、界面上叫法、方案里叫法都照状态机那张表认成英文键。 */
function taskStatusKey(naming, raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return '';
  return naming.keyOf === null ? raw.trim() : String(naming.keyOf(raw) ?? raw.trim());
}

/**
 * 排队原因：任务中心不自动派，排队里没别的原因又没人点名派过的，说清在等谁派；
 * 停下放回、有依赖、写范围撞这些照任务中心给的原句。
 */
function blockedOf(task) {
  const blocked = typeof task.blocked === 'string' ? task.blocked : '';
  if (blocked !== '' || task.status !== 'open' || task.dispatchRequested === true) return blocked;
  return `${TASK_CENTER_AWAIT_DISPATCH}：dispatch_task 带编号派出，或用户在任务中心点「派出」`;
}

/** 派活规则没改过时蜂群卡的字数上限，和派活规则插件的默认值一致。 */
const DEFAULT_CARD_MAX_CHARS = 1200;

/** 卡片超过蜂群能接的字数：发布当场说出来。不说的话件照样排进队，风却一直不接，看着像没人理。 */
async function cardTooLongHint(task, reply) {
  if (!isRecord(task) || task['container'] === true || !Array.isArray(task['steps'])) return '';
  const rules = pluginState(reply, 'dispatch-rules/state');
  const limits = [rules?.['limits'], rules?.['rules']?.['limits']].find(isRecord);
  const limit = Number(limits?.['cardMaxChars']) || DEFAULT_CARD_MAX_CHARS;
  let length;
  try {
    const { taskCard } = await import('../../task-board/center.mjs');
    length = taskCard(task).length;
  } catch {
    return '';
  }
  return length <= limit
    ? ''
    : `卡片 ${length} 字，超过上限 ${limit} 字，风这类成员接不了、会一直排队：用 task_edit 改短，或拆成几件`;
}

/** 给模型看的任务摘要：不塞整份事件，只给判断要用的几样。 */
function summarize(task) {
  return {
    id: task.id,
    parentId: task.parentId,
    title: task.title,
    taskType: task.taskType,
    status: task.status,
    statusLabel: task.statusLabel,
    version: task.version,
    blocked: blockedOf(task),
    claimedBy: task.claim?.memberId ?? '',
    writeScope: task.writeScope,
    attempt: task.attempt,
    submission: task.submission,
    review: task.review,
    stuckReason: task.stuckReason,
  };
}

/** task_list 默认摘要档：只有编号、标题、状态、版本、执行人、排队原因，不带 submission/review。 */
function summarizeBrief(task) {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    statusLabel: task.statusLabel,
    version: task.version,
    claimedBy: task.claim?.memberId ?? '',
    blocked: blockedOf(task),
  };
}

/**
 * 切页前先排好：未结束的件按板上的先后在前，已结束的件按结束时刻新的在前（没记结束时刻的看更新时间），
 * 和任务中心已结束分页同口径。不排的话新作废的件落到末页，翻第一页看不见最近结束的。
 */
function listingOrderOf(tasks) {
  const endedAt = (task) => Number(task.finishedAt ?? task.updatedAt) || 0;
  return tasks
    .map((task, index) => ({ task, index, finished: FINISHED_STATUSES.includes(task.status) }))
    .sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? 1 : -1;
      if (a.finished) {
        const byTime = endedAt(b.task) - endedAt(a.task);
        if (byTime !== 0) return byTime;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.task);
}

/** 插件状态快照里取一个插件的 state；回复里装的是所有插件的状态，原样给模型只是一张插件名单。 */
function pluginState(reply, key) {
  const states = isRecord(reply?.states) ? reply.states : {};
  const entry = states[key];
  return isRecord(entry?.state) ? entry.state : null;
}

/** 失败记录里的 at 可能是毫秒数，也可能是 ISO 串；统一折成毫秒，缺的返回 null。 */
function failureAt(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * 派活确认看到这件已在任务中心排着时回的那句：派活方据此知道已经派出去了，别再派一次（走查第 100 条）。
 * 只在这里定义，回执的 note 和单测都引用它。
 */
export const DISPATCH_QUEUED_TEXT = '已派出、排队中';

/** 排着的件给派活方的一句话：带上排队原因（等名额、等副本、写范围撞了这类），没有原因就只说在排。 */
function queuedNoteOf(reason) {
  const why = typeof reason === 'string' ? reason.trim() : '';
  return `${DISPATCH_QUEUED_TEXT}${why === '' ? '' : `：${why}`}。有名额就起会话，用 task_wait 等交回，别再派一次`;
}

/**
 * 任务中心里这件在派活命令发出之后有没有着落，回 'queued'（已派出、排队中）、'dispatched' 或 null：
 * - 排队中、有人点名派过（dispatchRequested）：在等名额或工作副本，任务中心有空位就派，算已派出排队中；
 *   点名派的记号本身就说明送到了，不再要求发命令之后动过（走查第 100 条：排着队却报「没留下任何记录」）。
 * - 排队中、发命令之后才新建的：就是这次派活记进去的（标在做没标成也照样排着），算已派出排队中。
 * - 不在排队中、发命令之后动过（派出、被领、做完验收）：算派出。
 * 先发布、再带编号派、命令半路丢了的件：一直排着、没人点名派、也不是这次建的，不算送到。
 */
function centerLandingOf(task, sentAt) {
  if (!isRecord(task)) return null;
  const after = (value) => {
    const at = Number(value);
    return Number.isFinite(at) && at >= sentAt;
  };
  if (task['status'] === 'open') {
    return task['dispatchRequested'] === true || after(task['createdAt']) ? 'queued' : null;
  }
  // 作废的不算送到：派活被挡下会另记一笔失败，回执照失败报。
  if (task['status'] === 'cancelled') return null;
  return after(task['updatedAt']) ? 'dispatched' : null;
}

/** 任务中心那件有了着落时给派活方的回执：排着的照实说已派出排队中，带上任务中心写的排队原因。 */
function landedOutcome(taskId, landing, task) {
  if (landing === 'queued') {
    return {
      value: {
        taskId,
        status: 'queued',
        note: queuedNoteOf(isRecord(task) ? blockedOf(task) : ''),
      },
      isError: false,
    };
  }
  return { value: { taskId, status: 'dispatched' }, isError: false };
}

/** 派活的结果：派出去了、排着等名额，还是被规则拦下。sentAt 是发命令的时刻，只认这之后记下的失败。 */
function dispatchOutcome(reply, taskId, sentAt = 0) {
  const state = pluginState(reply, 'dispatch/state');
  if (state === null)
    return {
      value: { taskId, error: '没拿到派活程序的回执，应用可能没开派活插件' },
      isError: true,
    };
  const pick = (list) =>
    (Array.isArray(list) ? list : []).filter((item) => item?.taskId === taskId).at(-1) ?? null;
  const failure = pick(state.dispatchFailures);
  // 同一件上一次派活留下的失败还留在快照里，不能盖住这次的结果：只认发命令之后才记下的失败。
  // 没有 at 的手写回执沿用老行为（当成本次的），免得旧调用方突然收不到失败。
  const at = failure === null ? null : failureAt(failure.at);
  if (failure !== null && (at === null || at >= sentAt)) {
    return { value: { taskId, status: 'failed', failure }, isError: true };
  }
  const queued = Array.isArray(state.deferredTaskIds) && state.deferredTaskIds.includes(taskId);
  const record = pick(state.dispatchRecords);
  return {
    value: {
      taskId,
      status: queued ? 'queued' : record !== null ? 'dispatched' : 'sent',
      ...(record === null ? {} : { record }),
      // 排进待派队列的也是派出去了：照实说排着、为什么排，别让派活方当成没派出去再派一次。
      ...(queued ? { note: queuedNoteOf(isRecord(record) ? record['reason'] : '') } : {}),
    },
    isError: false,
  };
}

/** 风没开时记下的待补写里，按任务编号或请求编号挑出针对这一件的。 */
function pendingFor(pending, taskId) {
  return (Array.isArray(pending) ? pending : []).filter(
    (item) => isRecord(item) && (item.taskId === taskId || item.requestId === taskId),
  );
}

/** 离线新发布的还没分到编号，只能按标题认领那一条。 */
function pendingByTitle(pending, title) {
  return (Array.isArray(pending) ? pending : []).filter(
    (item) => isRecord(item) && item.taskId === '' && item.title === title,
  );
}

/** 查任务：只回任务中心里的任务和决策门，带 taskId 时只回那一件。lookUp 用来补取已结束的件。 */
async function boardOutcome(reply, taskId, lookUp = null) {
  const state = pluginState(reply, 'task-board/state');
  if (state === null)
    return {
      value: { error: '没等到任务中心的回执：稍后重试查询，别当成任务不存在' },
      isError: true,
    };
  const wanted = typeof taskId === 'string' && taskId !== '' ? taskId : '';
  if (wanted !== '') {
    // 跟等交回的脚本读同一处：先看任务中心的真状态，找不到再退回旧队列。
    const found = taskFromReply(reply, wanted);
    const center = found.center;
    // 广播里只有未结束的件：已结束的件按编号单独取一次，查过去的活才查得到。
    // 只在旧队列里认到的（dispatch_task 派的活那边永远是 queued）也要取：任务中心那份才是真状态。
    const lookedUp =
      found.fromCenter !== true && lookUp !== null && activeOnlyPayload(reply)
        ? await lookUp(wanted)
        : null;
    const task = lookedUp ?? found.task;
    // 风没开时新发布、新改的只在 pending 里，tasks 还是上次写盘的旧样子。
    const pendingChanges = center?.offline === true ? pendingFor(center.pending, wanted) : [];
    if (task === null) {
      // 编号认不到，再按标题认一条：离线新发布的还没分到编号。
      const offlinePending =
        pendingChanges.length > 0 || center?.offline !== true
          ? pendingChanges
          : pendingByTitle(center.pending, wanted);
      if (offlinePending.length > 0) {
        return {
          value: {
            note: '风没开，已记下，风打开后补写',
            offline: true,
            taskId: wanted,
            pending: offlinePending,
          },
          isError: false,
        };
      }
      return {
        value: { error: `任务中心没有 ${wanted}：核对编号，或先用 task_list 看现在有哪些任务` },
        isError: true,
      };
    }
    const decisions = (Array.isArray(state.decisions) ? state.decisions : []).filter(
      (item) => item?.taskId === wanted,
    );
    const inCenter =
      lookedUp !== null ||
      (Array.isArray(center?.tasks) ? center.tasks : []).some((item) => item?.id === wanted);
    const events = Array.isArray(center?.events) ? center.events : [];
    return {
      value: {
        task,
        decisions,
        ...(pendingChanges.length > 0
          ? {
              offline: true,
              note: '风没开，已记下，风打开后补写',
              pending: pendingChanges,
            }
          : {}),
        ...(inCenter
          ? {
              status: String(task.status ?? ''),
              // 排队中、进行中的件没有验收意见和交回摘要：给状态中文名，别让人以为做完了。
              result: ['accepted', 'submitted'].includes(String(task.status))
                ? (task.review?.note ?? task.submission?.summary ?? statusText(String(task.status)))
                : statusText(String(task.status)),
              events: events
                .filter(
                  (item) =>
                    item?.taskId === wanted && typeof item.text === 'string' && item.text !== '',
                )
                .slice(-3)
                .map((item) => item.text),
            }
          : {}),
      },
      isError: false,
    };
  }
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const decisions = Array.isArray(state.decisions) ? state.decisions : [];
  // 不带编号：回整张板上的 tasks 和各群用量。
  return {
    value: { tasks, decisions, usageByGroup: state.usageByGroup ?? [] },
    isError: false,
  };
}

/**
 * lookup 命令的请求编号自己排：取一件、一批已结束的件，或按页取整张板的摘要。
 * 广播里只有未结束的件，这几样都得单独问任务中心一次，回执按 requestId 认。
 * 管道只放行 op=state 和写动作白名单里的几条，center 的只读动作 lookup 不在白名单里
 * （发 op=center 会被管道当场拒成 bad-actor）：取件借 op=state 这条只读通道过管道，
 * action 照写 lookup，任务中心按 action 分派（见 plugins/task-board/server/index.mjs）。
 * 同时带上 actor：任务中心算回执要看是谁在查，缺了它插件那头也认不出这次是谁的。
 */
function lookupRequestOf(input, actor) {
  const requestId = `mcp-lookup-${randomUUID()}`;
  return {
    requestId,
    command: {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state', action: 'lookup', actor, input, requestId },
    },
  };
}

/**
 * 按请求号查一次写命令的结果：借 op=state 这条只读通道过管道（action 照写 receipt），
 * 任务中心按 requestId 找最近那次写命令的回执，回得来就说明命令真生效了。
 */
function receiptRequestOf(wanted, actor) {
  const requestId = `mcp-receipt-${randomUUID()}`;
  return {
    requestId,
    command: {
      pluginId: 'task-board',
      event: 'task-board/command',
      payload: { op: 'state', action: 'receipt', actor, input: { requestId: wanted }, requestId },
    },
  };
}

/** 发群消息只报送到没有，不回整份插件快照。 */
function groupOutcome(reply) {
  return { ok: reply !== null && reply !== undefined };
}

/** 服务端只留最近一条任务中心回执，并发命令会把先到的顶掉；按到达顺序排队，保证每一条都拿到自己的回执。 */
let centerQueue = Promise.resolve();
function enqueueCenter(task) {
  const run = centerQueue.then(task);
  centerQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function createMcpServer(options = {}) {
  const sendCommand = options.sendCommand;
  // 派活单独一条通道：连不上风后台时由它回哨兵，不走 sendCommand 的直写/待写兜底。
  const sendDispatch =
    typeof options.sendDispatch === 'function' ? options.sendDispatch : sendCommand;
  const knowledge = typeof options.knowledge === 'function' ? options.knowledge : null;
  const role = options.role === 'executor' ? 'executor' : 'scheduler';
  const memberId =
    typeof options.memberId === 'string' && options.memberId !== ''
      ? options.memberId
      : role === 'scheduler'
        ? 'main-brain'
        : '';
  const owner =
    typeof options.owner === 'string' && options.owner !== ''
      ? options.owner
      : memberId === 'main-brain'
        ? 'Claude Code'
        : `${memberId}（风主助手）`;
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId : '';
  const conversationId = typeof options.conversationId === 'string' ? options.conversationId : '';
  const actor = role === 'executor' ? { role, memberId, sessionId } : { role, memberId };
  const memberActor = { role: 'member', memberId };
  const allowed = toolNamesFor(role, { butler: options.butler === true });
  let initialized = false;
  /** 这条连接见过的任务中心回执按请求编号存一份：并发里另一条命中的回包带上我这份时也取得到。 */
  const centerReceipts = new Map();
  /** 派活请求号 → 当时的任务号：重试带同一个号就还是同一件，不会另起一个新任务号。 */
  const dispatchRequestTaskIds = new Map();
  // 等交回时订阅管道推送：给了 options.pushStream 就照给的；没给时只在连得到活的风（设了数据文件夹或
  // 管道名）才去订阅，单测里没这两样就不碰本机的管道。订阅不上、老版本的风不支持推送就退回按间隔查。
  const openPushStream =
    typeof options.pushStream === 'function'
      ? options.pushStream
      : options.pushStream === false
        ? null
        : (taskId, notices) => {
            const dataRoot = (process.env['FENG_DATA_DIR'] ?? '').trim();
            const pipeName = (process.env['FENG_MCP_PIPE'] ?? '').trim();
            // 没连活的风（单测、命令行）就不去订阅，免得碰本机正开着的管道。
            if (dataRoot === '' && pipeName === '') return null;
            return openWaitPushStream(taskId, notices);
          };
  const waitNow = typeof options.now === 'function' ? options.now : Date.now;
  const waitSleep = typeof options.sleep === 'function' ? options.sleep : sleep;
  /** 往调用方推一条 MCP 通知（进度）；没给 notify（单测、老入口）就不推。 */
  const notify = typeof options.notify === 'function' ? options.notify : null;
  /**
   * 进度回报：调用方在 tools/call 的 _meta 里给了 progressToken 才发 notifications/progress，
   * 不然什么都不发（协议规定没要的不推）。同一次调用里进度数一路往上加。
   */
  function progressReporter(progressToken) {
    if (
      notify === null ||
      (typeof progressToken !== 'string' && typeof progressToken !== 'number')
    ) {
      return null;
    }
    let count = 0;
    return (message) => {
      count += 1;
      try {
        notify({
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken, progress: count, message },
        });
      } catch {
        // 推不出去不影响等。
      }
    };
  }

  /** 按编号一次取几件的全量字段：已结束的件不在广播里，查过去的活、detail=full 补正文都走这条。 */
  async function lookUpMany(taskIds) {
    if (taskIds.length === 0) return new Map();
    const { requestId, command } = lookupRequestOf({ taskIds }, actor);
    try {
      const { result } = centerResultOf(await sendCommand(command), requestId);
      const tasks = Array.isArray(result?.tasks) ? result.tasks : [];
      return new Map(
        tasks
          .filter((item) => isRecord(item) && typeof item.id === 'string')
          .map((item) => [item.id, item]),
      );
    } catch {
      return new Map();
    }
  }

  /** 单独取一件的全量字段：查不到、连不上、回执丢了都回 null，绝不抛。 */
  const lookUpOne = async (taskId) => (await lookUpMany([taskId])).get(taskId) ?? null;

  /**
   * 整张板按页取摘要：广播里只有未结束的件，几千件已结束时回全量会把回包撑过管道上限、命令超时。
   * 连不上、回执丢了、后台不认这条查法都回 null。
   * 回执里没有 finishedTotal 的是老服务端（不认 offset/limit 和状态筛选，回的是一整份）：
   * 这时标 paged: false，交给调用方照旧在本地筛、本地切页，新旧两版服务端都能用。
   */
  async function lookedUpPage(input) {
    const { requestId, command } = lookupRequestOf(input, actor);
    try {
      const { result } = centerResultOf(await sendCommand(command), requestId);
      if (!isRecord(result) || result['ok'] !== true) return null;
      const tasks = Array.isArray(result['tasks']) ? result['tasks'] : [];
      const total = Number(result['total']);
      // 新服务端回执带 finishedTotal 和这次要的页（pageSize）；老服务端只有 total 和整份 tasks。
      const paged =
        Number.isFinite(Number(result['finishedTotal'])) ||
        Number.isFinite(Number(result['pageSize']));
      return { tasks, total: paged && Number.isFinite(total) ? total : tasks.length, paged };
    } catch {
      return null;
    }
  }

  /** 写范围里在仓库里找不到的条目：只提醒不挡，新建的文件和目录本来就不存在。 */
  function writeScopeMissingOf(name, args, result) {
    const source = name === 'task_edit' && isRecord(args['changes']) ? args['changes'] : args;
    const scope = Array.isArray(source['writeScope']) ? source['writeScope'] : [];
    const given = typeof source['repoPath'] === 'string' ? source['repoPath'].trim() : '';
    const task = isRecord(result['task']) ? result['task'] : null;
    const repoPath =
      given !== '' ? given : typeof task?.repoPath === 'string' ? task.repoPath.trim() : '';
    if (repoPath === '') return [];
    return scope.filter(
      (entry) =>
        typeof entry === 'string' &&
        entry.trim() !== '' &&
        !existsSync(join(repoPath, entry.trim())),
    );
  }

  /** 写范围和没结束的旧活撞了：只提醒，发布照样成功。 */
  async function overlapHintOf(overlaps) {
    const { labels } = await statusNamingOf();
    return overlaps
      .map((item) => {
        const rec = isRecord(item) ? item : {};
        const id = typeof rec['id'] === 'string' ? rec['id'] : '';
        const title = typeof rec['title'] === 'string' ? rec['title'] : '';
        const status = typeof rec['status'] === 'string' ? rec['status'] : '';
        const label = labels !== null && Object.hasOwn(labels, status) ? labels[status] : status;
        return `写范围和 ${id}「${title}」（${label}）撞了：是同一件事就作废新发的这件，不是就写 dependsOn 排先后`;
      })
      .join('；');
  }

  async function callCenter(name, args, whoNote = '') {
    return await enqueueCenter(async () => {
      // 在岗者调任何调度工具都顺带刷新动静：随这次动作一起带进任务中心，和动作同一事务写盘。
      // 接岗、交岗本身不算干活，不给它们刷；辅助蜂群那几个只读/报平安工具也不替主脑刷。
      const beatOn =
        SCHEDULER_TOOL_NAMES.includes(name) &&
        name !== 'commander_take' &&
        name !== 'commander_release';
      const callInput = beatOn ? { ...args, __commanderBeatWho: owner } : args;
      // 请求编号：调用方从超时回包带回的就原样沿用，任务中心按它认「这是同一笔」不会重复执行；
      // 没带才自己起一个随机号，保证不同进程、重开服务都不撞号。
      // 超时文案里写的是 requestId，schema 里写的是 idempotencyKey：两个名字都收，
      // 照文案带 requestId 重试的调用方不会被参数校验当场拒掉、退化成不带号重发。
      const givenRequestId = pickRequestId(args);
      const requestId = givenRequestId || `mcp-center-${randomUUID()}`;
      const action = CENTER_ACTIONS[name];
      // 群聊里由风登记的任务也一样带派活方那段对话号：中心存进 sourceConversationId 再发给界面。
      // 不是对话里登记的（命令行直连 MCP）没这个号，就不带。
      const requester =
        name === 'task_publish' ? requesterConversationOf(args, conversationId) : '';
      let reply;
      try {
        reply = await sendCommand({
          type: 'plugin:event',
          pluginId: 'task-board',
          event: 'task-board/command',
          payload: {
            op: 'center',
            action,
            actor: name === 'task_propose' ? memberActor : actor,
            input: callInput,
            ...(requester === '' ? {} : { requesterConversationId: requester }),
            requestId,
          },
        });
      } catch (error) {
        // 写命令已送进基座排着、只是没等到回话：回「可能已生效」带请求号，让调用方先查再决定，
        // 不要报成失败——报失败它就会原样重试，任务中心虽能按请求号去重，仍白白多走一趟管道。
        if (WRITE_CENTER_NAMES.has(name) && isWriteTimeout(error)) {
          return {
            value: {
              commandSent: true,
              requestId,
              note: '命令已送出、基座还没回话，可能已经生效：先用 query_task 带这个 requestId 查结果；要重试就带同一个 requestId，任务中心不会重复执行',
            },
            isError: false,
          };
        }
        throw error;
      }
      absorbReceipts(centerOfReply(reply), centerReceipts);
      const { center, result } = centerResultOf(reply, requestId, centerReceipts);
      const duty = onDutyOf(center);
      // task_list 走的是任务中心不落盘的查看分支，input 里那份身份刷不上动静：
      // 读回在岗记录、是本机在岗就单独发一次刷新，免得正在干活的指挥 5 分钟后被当成没动静顶掉。
      if (name === 'task_list' && duty.commander !== null && duty.commander.who === owner) {
        try {
          await sendCommand({
            pluginId: 'task-board',
            event: 'task-board/command',
            payload: {
              op: 'center',
              action: 'commanderBeat',
              actor,
              input: { who: owner },
              requestId: `mcp-beat-${randomUUID()}`,
            },
          });
        } catch {
          // 刷不上动静不该让列板失败：下一次调度调用还会再刷。
        }
      }
      // 写范围里的条目在仓库里找不到只提醒、不挡发布：新建的文件和目录本来就不存在。
      const scopeMissing =
        (name === 'task_publish' || name === 'task_edit') && isRecord(result)
          ? writeScopeMissingOf(name, args, result)
          : [];
      const overlaps =
        name === 'task_publish' && isRecord(result) && Array.isArray(result['overlaps'])
          ? result['overlaps']
          : [];
      const overlapHint = overlaps.length === 0 ? '' : await overlapHintOf(overlaps);
      const cardHint =
        (name === 'task_publish' || name === 'task_edit') && isRecord(result) && result.ok === true
          ? await cardTooLongHint(result.task, reply)
          : '';
      if (name === 'task_list') {
        const naming = await statusNamingOf();
        const status = taskStatusKey(naming, args['status']);
        const parentId = typeof args['parentId'] === 'string' ? args['parentId'] : '';
        const memberId = typeof args['memberId'] === 'string' ? args['memberId'] : '';
        const updatedAfter =
          typeof args['updatedAfter'] === 'number' && Number.isFinite(args['updatedAfter'])
            ? args['updatedAfter']
            : 0;
        const detail = args['detail'] === 'full' ? 'full' : 'summary';
        const limit = positiveNumber(args['limit'], 50);
        const cursor = typeof args['cursor'] === 'string' ? Number(args['cursor']) : 0;
        const start = Number.isFinite(cursor) && cursor > 0 ? Math.floor(cursor) : 0;
        // 广播里只有未结束的件：不带状态看整张板、或专看已结束的状态，按页向任务中心现取摘要。
        // 风没开时直写和离线回的本就是全量，不用再取。
        const wantsAll = status === '' || FINISHED_STATUSES.includes(status);
        const needsLookup = wantsAll && activeOnlyCenter(center);
        const looked = needsLookup
          ? await lookedUpPage({
              ...(status === '' ? {} : { status }),
              ...(parentId === '' ? {} : { parentId }),
              ...(memberId === '' ? {} : { memberId }),
              ...(updatedAfter === 0 ? {} : { updatedAfter }),
              offset: start,
              limit,
            })
          : null;
        // 已结束的件只在任务中心那份里：取不到就报错，不能把只有未结束件的快照当成 0 条。
        if (needsLookup && looked === null && FINISHED_STATUSES.includes(status)) {
          return { value: { error: '没取到已结束的件，稍后重查' }, isError: true };
        }
        const fallback = Array.isArray(center?.tasks) ? center.tasks : [];
        // 服务端分好页的（回执带 finishedTotal）直接用它那一页；老服务端给的是整份，
        // 和取不到时一样在本地按状态、上级、执行人、更新时间筛，再按板上先后切页。
        const serverPaged = looked !== null && looked.paged;
        const source = looked === null ? fallback : looked.tasks;
        const matched = serverPaged
          ? []
          : source.filter(
              (task) =>
                (status === '' || task.status === status) &&
                (parentId === '' || task.parentId === parentId) &&
                (memberId === '' || task.claim?.memberId === memberId) &&
                (updatedAfter === 0 || Number(task.updatedAt) > updatedAfter),
            );
        const page = serverPaged
          ? looked.tasks
          : listingOrderOf(matched).slice(start, start + limit);
        const total = serverPaged ? looked.total : matched.length;
        const nextCursor = start + page.length < total ? String(start + page.length) : '';
        // 摘要档只有判断要用的几样；要正文时按这一页的编号再取一次全字段。
        const full =
          detail === 'full' && page.length > 0
            ? await lookUpMany(page.map((task) => task.id).filter((id) => typeof id === 'string'))
            : new Map();
        return {
          value: {
            commander: duty.commander,
            commanderNote: duty.note,
            tasks: page.map((task) =>
              detail === 'full' ? summarize(full.get(task.id) ?? task) : summarizeBrief(task),
            ),
            total,
            ...(looked === null && needsLookup
              ? { note: '已结束的件这次没取到，只列了未结束的；稍后重查' }
              : {}),
            ...(nextCursor === '' ? { hasMore: false } : { nextCursor, hasMore: true }),
            // 风没开时读的是库里的存档，另报还有几条记下了、等风打开补写
            ...(center?.offline === true
              ? {
                  offline: true,
                  pendingCount: Number(center.pendingCount) || 0,
                  pending: Array.isArray(center.pending) ? center.pending : [],
                }
              : {}),
          },
          isError: center === null,
        };
      }
      if (result === null) {
        return {
          value: { error: '没等到这条命令的回执：稍后重查任务中心确认结果，别直接重试写操作' },
          isError: true,
        };
      }
      const value = {
        ok: result.ok,
        commander: duty.commander,
        commanderNote: duty.note,
        ...(whoNote === '' ? {} : { note: whoNote }),
        ...(result.error === '' ? {} : { error: result.error }),
        ...(result.returned === true ? { returned: true } : {}),
        ...(result.queued === true
          ? { queued: true, note: '风没开，已记下；风下次打开时自动补写进任务中心' }
          : {}),
        ...(isRecord(result.task)
          ? { task: summarize({ ...result.task, statusLabel: '', blocked: '' }) }
          : {}),
        ...(name === 'task_card' && typeof result.card === 'string' ? { card: result.card } : {}),
        ...(scopeMissing.length === 0
          ? {}
          : {
              writeScopeMissing: scopeMissing,
              writeScopeHint: `写范围里这几条在仓库里找不到：${scopeMissing.join('、')}；要新建的可以不管，路径写错的用 task_edit 改；副本里跑的端到端件改到写范围外的文件，交回后不会摘回主仓`,
            }),
        ...(overlaps.length === 0 ? {} : { overlaps }),
        ...(overlapHint === '' ? {} : { overlapHint }),
        ...(cardHint === '' ? {} : { cardHint }),
      };
      return { value, isError: !result.ok };
    });
  }

  /** 管家的工具：发给管家插件，按请求编号等它回结果；体检这类要跑一会儿的多等几轮。 */
  async function callButler(name, args) {
    const requestId = `mcp-butler-${randomUUID()}`;
    let reply = await sendCommand({
      pluginId: 'butler',
      event: 'butler/command',
      payload: {
        op: 'tool',
        tool: BUTLER_TOOLS[name],
        params: args,
        requestId,
        sessionId,
        conversationId,
      },
    });
    for (let waited = 0; waited <= BUTLER_WAIT_MS; waited += BUTLER_POLL_MS) {
      const found = butlerResultOf(reply, requestId);
      if (found !== null)
        return { value: { text: String(found.text ?? '') }, isError: found.ok !== true };
      await sleep(BUTLER_POLL_MS);
      reply = await sendCommand({
        pluginId: 'butler',
        event: 'butler/command',
        payload: { op: 'state' },
      });
    }
    return { value: { error: '管家没回话：管家插件可能没开，或者体检还没跑完' }, isError: true };
  }

  /** 等的期间收到的派活通知和看门狗预警：一帧一条，重复帧只记一次；没有编号的队列提醒也收。 */
  function createWaitNotices(onWatchAlert = null) {
    const list = [];
    const seen = new Set();
    const alerts = [];
    const alertSeen = new Set();
    return {
      add(frame) {
        if (!isRecord(frame)) return;
        if (isWatchAlertFrame(frame)) {
          const alert = watchAlertSummaryOf({ frame });
          const key = [alert.taskId, alert.kind, alert.detail, alert.at].join('|');
          if (!alertSeen.has(key)) {
            alertSeen.add(key);
            alerts.push(alert);
            if (typeof onWatchAlert === 'function') onWatchAlert(alert);
          }
        }
        if (frame.push !== 'dispatch_notice') return;
        const payload = isRecord(frame.payload) ? frame.payload : {};
        const kind = typeof payload.kind === 'string' ? payload.kind : '';
        const message = typeof payload.message === 'string' ? payload.message : '';
        if (kind === '' || message === '') return;
        const at = typeof payload.at === 'number' && Number.isFinite(payload.at) ? payload.at : 0;
        const taskId = typeof payload.taskId === 'string' ? payload.taskId : '';
        const key = [kind, message, at, taskId].join('\0');
        if (seen.has(key)) return;
        seen.add(key);
        list.push({
          kind,
          message,
          at: at === 0 ? '' : new Date(at).toISOString(),
          taskId,
        });
      },
      value() {
        return list.map((notice) => ({ ...notice }));
      },
      alerts() {
        return alerts.map((alert) => ({ ...alert }));
      },
    };
  }

  /** 给任意推送流套一层：next() 带回的帧抄进通知列表；真管道只叫醒，帧从连接上抄。 */
  function watchWaitNotices(pushes, notices) {
    if (pushes === null || typeof pushes.next !== 'function') return pushes;
    return {
      next: async () => {
        const frame = await pushes.next();
        notices.add(frame);
        return frame;
      },
      close() {
        if (typeof pushes.close === 'function') pushes.close();
      },
    };
  }

  /** 订阅等待推送：订状态和派活通知两类，从连接帧里自个儿解析通知（next() 不带载荷）。 */
  async function openWaitPushStream(taskId, notices) {
    let contracts = null;
    try {
      contracts = await import('@feng/contracts');
    } catch {
      contracts = null;
    }
    const events = [
      contracts?.TASK_MCP_PUSH_TASK_CHANGED ?? WAIT_PUSH_EVENTS[0],
      contracts?.TASK_MCP_PUSH_DISPATCH_NOTICE ?? WAIT_PUSH_EVENTS[1],
      WAIT_PUSH_EVENTS[2],
    ];
    let createConnection;
    if (contracts !== null) {
      try {
        const net = await import('node:net');
        const noticeEvent = events[1];
        createConnection = (pipePath) => {
          const socket = net.createConnection(pipePath);
          let buffer = '';
          socket.on('data', (chunk) => {
            buffer += String(chunk);
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              let frame;
              try {
                frame = contracts.readTaskMcpServerFrame(line);
              } catch {
                continue;
              }
              if (frame === null || frame === undefined || !contracts.isTaskMcpPushFrame(frame))
                continue;
              if (frame.push === noticeEvent || frame.push === WAIT_PUSH_EVENTS[2])
                notices.add(frame);
            }
          });
          return socket;
        };
      } catch {
        createConnection = undefined;
      }
    }
    return openPipePushStream({
      taskId,
      events,
      ...(createConnection === undefined ? {} : { createConnection }),
    });
  }

  /** 已经因某条事件回来过的记下来：同一条没进展再等不算新动静。按服务实例存，换连接重新算。 */
  const answeredWaitEvents = new Map();

  /** task_wait：派完活等交回，交回/无响应/卡住/超时/久无动静/编号不存在都有话回。 */
  /**
   * 派活命令送到了、回执里还没这件的记录：基座回的是发命令那一刻的快照，派活那边可能还在走。
   * 隔一秒问一次派活的状态，等到这件有了下落（派出、排队、失败，或任务中心里排着、动过）就照实回；
   * 任务中心里排着的回「已派出、排队中」，不判失败（centerLandingOf）。
   * 等满 DISPATCH_CONFIRM_MS 两边还是一点痕迹都没有，回 null，由调用方当场报失败。
   */
  async function confirmDispatch(taskId, sentAt) {
    const deadline = waitNow() + DISPATCH_CONFIRM_MS;
    for (;;) {
      await waitSleep(DISPATCH_CONFIRM_EVERY_MS);
      let reply;
      try {
        reply = await sendDispatch({
          pluginId: 'dispatch',
          event: 'dispatch/command',
          payload: { op: 'state', taskId },
        });
      } catch {
        reply = null;
      }
      if (reply !== null && reply !== DISPATCH_BACKEND_DOWN) {
        const outcome = dispatchOutcome(reply, taskId, sentAt);
        if (outcome.value.status !== 'sent') return outcome;
        const found = taskFromReply(reply, taskId);
        // 广播里没认到：可能已经做完验收（广播只带未结束的件，风几秒就交回的活就是这样），
        // 也可能这份回包里恰好没带任务中心的状态。按编号单独取一次，有了着落就算送到。
        const task = found.fromCenter === true ? found.task : await lookUpOne(taskId);
        const landing = centerLandingOf(task, sentAt);
        if (landing !== null) return landedOutcome(taskId, landing, task);
      }
      if (waitNow() >= deadline) return null;
    }
  }

  async function callTaskWait(args, progressToken) {
    const taskId = typeof args['taskId'] === 'string' ? args['taskId'].trim() : '';
    if (taskId === '') {
      return { value: { error: '等交回要给 taskId：任务中心编号或派活返回的编号' }, isError: true };
    }
    const askedMinutes = positiveNumber(args['maxMinutes'], WAIT_MAX_MIN);
    const maxMinutes = Math.min(askedMinutes, WAIT_CAP_MIN);
    const report = progressReporter(progressToken);
    let reportedAt = waitNow();
    const onTick =
      report === null
        ? null
        : ({ waitedMs, status, reached, error }) => {
            if (waitNow() - reportedAt < WAIT_PROGRESS_EVERY_MS) return;
            reportedAt = waitNow();
            const minutes = Math.max(1, Math.round(waitedMs / 60_000));
            report(
              reached
                ? `等 ${taskId} 已 ${minutes} 分钟，现在是 ${status === '' ? '还没查到' : statusText(status)}`
                : `等 ${taskId} 已 ${minutes} 分钟，这一拍没拿到风的回话：${error || '没回话'}`,
            );
          };
    const quietMinutes = positiveNumber(args['quietMinutes'], WAIT_QUIET_MIN);
    // 任务中心新加的三种动静：进程退出、疑似卡死、没进展，看到就回来，不再闷等到超时。
    const eventLabels = Object.freeze({
      process_exited: '进程退了',
      hung: '疑似卡死',
      no_progress: '没有进展',
    });
    const eventStatus = '__wait_event__';
    let eventHit = null;
    let alertHit = null;
    let alertStatus = null;
    let alertFromPush = false;
    let lastDoing = null;
    const seen = answeredWaitEvents.get(taskId) ?? new Set();
    // 预警先记待定：只有确认任务还值得上级定夺时才叫醒，失联/交回仍按原状态判。
    const pendingWatchAlerts = new Map();
    if (answeredWaitEvents.has(taskId) === false) answeredWaitEvents.set(taskId, seen);
    const durationText = (ms) =>
      ms >= 60_000 ? Math.round(ms / 60_000) + ' 分钟' : Math.max(1, Math.round(ms / 1000)) + ' 秒';
    // 风关着时没人定时扫：每拍借任务中心自己的 sweep 按当前时间扫一遍到期租约，
    // 和直写路径开库那次同一个函数，不另写判定；扫出来的无响应当场看得见。
    const { sweep: sweepCenter } = await import('../../task-board/center.mjs');
    const sendWithSweep = async (command) => {
      const reply = await sendCommand(command);
      const board = reply?.states?.['task-board/state'];
      const center = board?.state?.center;
      if (center !== null && typeof center === 'object' && Array.isArray(center.tasks)) {
        const tasks = new Map(
          center.tasks
            .filter((task) => isRecord(task) && typeof task.id === 'string')
            .map((task) => {
              return [task.id, task];
            }),
        );
        const swept = sweepCenter({ tasks }, waitNow());
        if (swept.events.length > 0) {
          center.events = [...(Array.isArray(center.events) ? center.events : []), ...swept.events];
        }
        const current = tasks.get(taskId);
        const currentStatus = isRecord(current) ? String(current.status ?? '') : '';
        if (alertHit === null) {
          const found = watchAlertFromCenter(center, [taskId], pendingWatchAlerts, waitNow());
          if (found !== null) {
            alertHit = found;
            alertStatus = currentStatus;
            if (isRecord(current)) current.status = eventStatus;
          }
        }
        if (alertHit === null && alertFromPush) {
          const pushed = pendingWatchAlerts.get(taskId);
          if (pushed !== undefined) {
            alertHit = pushed;
            alertStatus = currentStatus;
            if (isRecord(current)) current.status = eventStatus;
          }
        }
        const claim = isRecord(current?.claim) ? current.claim : null;
        const doing = typeof claim?.doing === 'string' && claim.doing !== '' ? claim.doing : '';
        if (doing !== '') {
          lastDoing = {
            text: doing,
            since: Number.isFinite(claim?.doingSince) ? claim.doingSince : waitNow(),
          };
        }
        // 进程退出会清掉 claim，所以从后往前认事件，同时记住上拍看到的 doing。
        if (
          eventHit === null &&
          ['claimed', 'lost', 'stuck'].includes(String(current?.status ?? ''))
        ) {
          const events = Array.isArray(center.events) ? center.events : [];
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const candidate = events[i];
            if (!isRecord(candidate) || candidate.taskId !== taskId) continue;
            const kind = String(candidate.kind ?? '');
            if (!Object.keys(eventLabels).includes(kind)) continue;
            const key =
              kind + '|' + String(candidate.at ?? '') + '|' + String(candidate.text ?? '');
            if (seen.has(key)) continue;
            seen.add(key);
            eventHit = {
              kind,
              text: typeof candidate.text === 'string' ? candidate.text : '',
              status: String(current.status),
              doing: lastDoing === null ? '' : lastDoing.text,
              doingMs: lastDoing === null ? 0 : Math.max(0, waitNow() - lastDoing.since),
            };
            // 借一个不会和真状态撞的哨兵让 pollTask 当场停，原状态回头还原。
            current.status = eventStatus;
            break;
          }
        }
      }
      return reply;
    };
    // 结束态：交回类加上无响应、卡住，再加事件哨兵，看到就当场回来，不用等超时。
    const endStatuses = Object.freeze([...WAIT_STOP_STATUSES, 'lost', 'stuck', eventStatus]);
    // 订阅管道推送：状态一变就叫醒，15 秒那一拍只当兜底；订阅不上照旧按间隔查。
    const notices = createWaitNotices((alert) => {
      if (alert.taskId !== '' && alert.taskId !== taskId) return;
      if (alertHit === null && (alert.kind || '') !== '' && (alert.detail || '') !== '') {
        alertFromPush = true;
        pendingWatchAlerts.set(taskId, alert);
      }
    });
    let pushes = null;
    if (openPushStream !== null) {
      try {
        pushes = await openPushStream(taskId, notices);
      } catch {
        pushes = null;
      }
    }
    pushes = watchWaitNotices(pushes, notices);
    let result;
    try {
      result = await pollTask({
        taskId,
        timeoutMs: maxMinutes * 60_000,
        quietMs: quietMinutes * 60_000,
        everyMs: WAIT_EVERY_MS,
        stopStatuses: endStatuses,
        missingIsError: true,
        unreachableMs: WAIT_UNREACHABLE_MS,
        onTick,
        sendCommand: sendWithSweep,
        pushes,
        sleep: waitSleep,
        now: waitNow,
      });
    } finally {
      if (pushes !== null && typeof pushes.close === 'function') pushes.close();
    }
    if (eventHit !== null) {
      result.status = eventHit.status;
      if (isRecord(result.task)) result.task.status = eventHit.status;
    }
    if (alertStatus !== null && result.status === eventStatus) {
      result.status = alertStatus;
      if (isRecord(result.task)) result.task.status = alertStatus;
    }
    const status = result.status;
    const trouble = status === 'lost' || status === 'stuck';
    const returned =
      result.kind === 'settled' && ['accepted', 'completed', 'done', 'submitted'].includes(status);
    const task = result.task ?? {};
    const events = Array.isArray(result.center?.events) ? result.center.events : [];
    const reason = trouble
      ? status === 'stuck'
        ? String(task.stuckReason ?? '没报原因')
        : (events.findLast(
            (event) =>
              isRecord(event) &&
              event.taskId === taskId &&
              (event.kind === 'lost' || event.kind === 'process_exited'),
          )?.text ?? '会话没了，标失联、放开文件')
      : '';
    const lastActivityAt = result.activity?.at;
    const lastProgressAt =
      typeof task.progress?.at === 'number' ? task.progress.at : lastActivityAt;
    const statusLabel = trouble ? (status === 'lost' ? '失联' : '卡住') : statusText(status);
    const doingLine =
      eventHit === null
        ? ''
        : eventHit.doing === ''
          ? '正在做：没记录\n'
          : '正在做：' + eventHit.doing + '，' + durationText(eventHit.doingMs) + '\n';
    const value = {
      taskId,
      returned,
      status,
      statusLabel,
      ...(trouble ? { reason } : {}),
      // 成员那边多记了一条失败（起不来、会话崩、换人）：把新记的几条原样交回去，别让模型只看一句「还在做」。
      ...(result.kind === 'member_failed'
        ? {
            memberFailed: true,
            failures: (Array.isArray(result.failures) ? result.failures : []).map((item) => ({
              memberId: typeof item?.memberId === 'string' ? item.memberId : '',
              kind: typeof item?.kind === 'string' ? item.kind : '',
              message: typeof item?.message === 'string' ? item.message : '',
              final: item?.final === true,
            })),
          }
        : {}),
      ...(eventHit === null
        ? {}
        : {
            eventKind: eventHit.kind,
            eventLabel: eventLabels[eventHit.kind],
            eventText: eventHit.text,
            doing: eventHit.doing,
            doingMs: eventHit.doingMs,
            doingMinutes: Math.round(eventHit.doingMs / 60_000),
          }),
      ...(typeof lastProgressAt === 'number'
        ? { lastProgressAt: new Date(lastProgressAt).toISOString() }
        : {}),
      ...(alertHit === null ? {} : { watchAlert: { ...alertHit } }),
      notices: notices.value(),
      waitedMinutes: Math.round((result.waitedMs ?? 0) / 60_000),
      ...(result.kind === 'unreachable'
        ? { unreachable: true, ...(result.error ? { error: result.error } : {}) }
        : {}),
      ...(result.kind === 'timeout' && askedMinutes > maxMinutes
        ? {
            capped: true,
            note: `一次最多等 ${WAIT_CAP_MIN} 分钟（调用方客户端有空闲超时），还没结果：接着再调 task_wait 等`,
          }
        : {}),
      ...(result.activity !== null
        ? {
            lastActivityAt: new Date(result.activity.at).toISOString(),
            lastActivity: result.activity.text,
          }
        : {}),
      text:
        describeWait(result) +
        (trouble
          ? '\n状态：' +
            status +
            '（' +
            statusLabel +
            '）\n原因：' +
            reason +
            '\n最后进度：' +
            (typeof lastProgressAt === 'number'
              ? new Date(lastProgressAt).toISOString()
              : '没有记录') +
            '\n'
          : '') +
        (eventHit === null
          ? ''
          : '\n事件：' +
            eventLabels[eventHit.kind] +
            '\n记录：' +
            eventHit.text +
            '\n' +
            doingLine) +
        (alertHit === null ? '' : '\n' + watchAlertLine(alertHit)),
    };
    return {
      value,
      isError:
        result.kind === 'missing' || result.kind === 'failed' || result.kind === 'unreachable',
    };
  }

  /**
   * task_wait_batch：一批在做的活一起等。判定（什么时候该回来）和清单排版都用 batch-wait.mjs 那一份，
   * 和 wait.mjs --batch 一字不差；这里只把命令行那份 { code, output } 换成工具交回的 JSON。
   */
  async function callTaskWaitBatch(args) {
    const given = Array.isArray(args['taskIds']) ? args['taskIds'] : [];
    const taskIds = [];
    for (const item of given) {
      const taskId = typeof item === 'string' ? item.trim() : '';
      if (taskId !== '' && !taskIds.includes(taskId)) taskIds.push(taskId);
    }
    if (taskIds.length === 0) {
      return {
        value: { error: '一批一起等要给 taskIds：至少一个任务中心编号或派活返回的编号' },
        isError: true,
      };
    }
    const maxMinutes = positiveNumber(args['maxMinutes'], WAIT_MAX_MIN);
    // 一条推送订阅整批共用，和命令行 --batch 一样；订阅不上（老版本的风、单测）就退回按间隔查。
    let alertHit = null;
    let wakeAlert = () => undefined;
    const alertInterrupt = new Promise((resolveAlert) => {
      wakeAlert = resolveAlert;
    });
    const seenWatchAlerts = new Set();
    const notices = createWaitNotices((alert) => {
      if (alertHit !== null) return;
      if (alert.taskId !== '' && !taskIds.includes(alert.taskId)) return;
      alertHit = alert;
      wakeAlert({ kind: 'interrupted', reason: 'watch_alert' });
    });
    const sendWithWatch = async (command) => {
      const reply = await sendCommand(command);
      if (alertHit === null) {
        const center = reply?.states?.['task-board/state']?.state?.center;
        const found = watchAlertFromCenter(center, taskIds, seenWatchAlerts, waitNow());
        if (found !== null) {
          alertHit = found;
          wakeAlert({ kind: 'interrupted', reason: 'watch_alert' });
        }
      }
      return reply;
    };
    let pushes = null;
    if (openPushStream !== null) {
      try {
        pushes = await openPushStream('', notices);
      } catch {
        pushes = null;
      }
    }
    pushes = watchWaitNotices(pushes, notices);
    let result;
    try {
      result = await waitForBatch({
        taskIds,
        timeoutMs: maxMinutes * 60_000,
        everyMs: WAIT_EVERY_MS,
        sendCommand: sendWithWatch,
        pushes,
        interrupts: alertInterrupt,
        sleep: waitSleep,
        now: waitNow,
      });
    } finally {
      if (pushes !== null && typeof pushes.close === 'function') pushes.close();
    }
    if (alertHit !== null) {
      return {
        value: {
          taskIds,
          returned: false,
          code: result.code,
          verdict: 'watch_alert',
          watchAlert: { ...alertHit },
          notices: notices.value(),
          text:
            watchAlertLine(alertHit) +
            '\n' +
            (typeof result.output === 'string' ? result.output : ''),
        },
        isError: false,
      };
    }
    const verdict = isRecord(result.verdict) ? result.verdict : {};
    const kind = typeof verdict['kind'] === 'string' ? verdict['kind'] : '';
    const taskId = typeof verdict['taskId'] === 'string' ? verdict['taskId'] : '';
    const reason = typeof verdict['reason'] === 'string' ? verdict['reason'] : '';
    const value = {
      taskIds,
      // 全交回了才是 true；要拍板、失败、到上限都是 false，看 verdict 和清单。
      returned: kind === 'all_returned',
      code: result.code,
      verdict: kind,
      notices: notices.value(),
      ...(kind === 'decision'
        ? {
            taskId,
            decisionId: typeof verdict['decisionId'] === 'string' ? verdict['decisionId'] : '',
            question: typeof verdict['question'] === 'string' ? verdict['question'] : '',
          }
        : {}),
      ...(kind === 'failed' || kind === 'no_redispatch'
        ? { taskId, ...(reason === '' ? {} : { reason }) }
        : {}),
      // 清单就是命令行 --batch 打出来的那份：每件的状态、提交号、交回路径。
      text: typeof result.output === 'string' ? result.output : '',
    };
    // 失败到最终、没人再派这两样在命令行是退出码 1：工具这边照旧标成出错，让调用方看得见。
    return { value, isError: result.code === BATCH_EXIT.failed };
  }

  /** 事件种类：任务状态变化摊成五类，让派活方一眼看出是交回、卡住、失联、换人还是出错。 */
  const EVENT_KIND_OF_STATUS = Object.freeze({
    submitted: '交回',
    accepted: '交回',
    completed: '交回',
    done: '交回',
    stuck: '卡住',
    replan: '卡住',
    lost: '失联',
    cancelled: '出错',
    failed: '出错',
  });

  /** 派活通知的种类摊成五类：换人重派、失联、卡住，其余都算出错。 */
  function eventKindOfNotice(kind) {
    if (kind === 'member_failed') return '换人';
    if (kind === 'center_lost') return '失联';
    if (
      kind === 'center_stuck' ||
      kind === 'center_hung' ||
      kind === 'center_no_progress' ||
      kind === 'dispatch_exit_stuck'
    ) {
      return '卡住';
    }
    return '出错';
  }

  /** 从任务中心的全量里挑出值得报的事件：到终态的，或多了失败（换人/出错）。 */
  function eventsFromCenter(center, taskIds, seen, now) {
    const found = [];
    const tasks = Array.isArray(center?.tasks) ? center.tasks : [];
    const wanted = taskIds.length === 0 ? null : new Set(taskIds);
    const titleOf = new Map();
    for (const task of tasks) {
      if (isRecord(task) && typeof task.id === 'string' && typeof task.title === 'string') {
        titleOf.set(task.id, task.title);
      }
    }
    for (const task of tasks) {
      if (!isRecord(task) || typeof task.id !== 'string') continue;
      const taskId = task.id;
      if (wanted !== null && !wanted.has(taskId)) continue;
      const status = String(task.status ?? '');
      let eventKind = EVENT_KIND_OF_STATUS[status] ?? '';
      let text = '';
      let at = now;
      let watchAlert = null;
      const taskEvents = Array.isArray(center?.events) ? center.events : [];
      for (let i = taskEvents.length - 1; i >= 0; i -= 1) {
        const candidate = taskEvents[i];
        if (
          !isRecord(candidate) ||
          candidate.kind !== 'watch_alert' ||
          textValue(candidate.taskId) !== taskId
        )
          continue;
        watchAlert = watchAlertSummaryOf({ task, event: candidate, now });
        at = typeof candidate.at === 'number' ? candidate.at : now;
        break;
      }
      if (watchAlert !== null) {
        eventKind = '预警';
        text = watchAlertLine(watchAlert);
      } else if (eventKind !== '') {
        const note = task.review?.note;
        // 卡住先看卡住原因：成员额度用完、连不上模型这类真实报错写在 stuckReason 里，主助手要一眼看到。
        const stuckReason =
          eventKind === '卡住' && typeof task.stuckReason === 'string' ? task.stuckReason : '';
        text =
          stuckReason !== ''
            ? stuckReason
            : typeof note === 'string' && note !== ''
              ? note
              : statusText(status);
        at = typeof task.updatedAt === 'number' ? task.updatedAt : now;
      } else {
        const failures = Array.isArray(task.failures) ? task.failures : [];
        const last = failures[failures.length - 1];
        if (isRecord(last)) {
          eventKind = last.final === true ? '出错' : '换人';
          text = typeof last.message === 'string' ? last.message : '成员那边出了错';
          at = typeof last.at === 'number' ? last.at : now;
        }
      }
      if (eventKind === '') continue;
      const key = taskId + '|' + eventKind + '|' + at;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        taskId,
        title: titleOf.get(taskId) ?? taskId,
        kind: eventKind,
        text,
        at: new Date(at).toISOString(),
        ...(watchAlert === null ? {} : { watchAlert }),
      });
    }
    return found;
  }

  /** 把一帧推送摊成事件：dispatch_notice 自带正文；task_changed 只有编号，正文回头查任务中心补。 */
  function eventFromFrame(frame, taskIds) {
    if (!isRecord(frame)) return null;
    if (isWatchAlertFrame(frame)) {
      const alert = watchAlertSummaryOf({ frame });
      if (alert.taskId !== '' && taskIds.length > 0 && !taskIds.includes(alert.taskId)) return null;
      return {
        taskId: alert.taskId,
        title: alert.taskId,
        kind: '预警',
        text: watchAlertLine(alert),
        at: alert.at,
        watchAlert: alert,
      };
    }
    if (frame.push !== 'dispatch_notice') return null;
    const payload = isRecord(frame.payload) ? frame.payload : {};
    const taskId = typeof payload.taskId === 'string' ? payload.taskId : '';
    if (taskId !== '' && taskIds.length > 0 && !taskIds.includes(taskId)) return null;
    const kind = typeof payload.kind === 'string' ? payload.kind : '';
    if (kind === '') return null;
    return {
      taskId,
      title: taskId,
      kind: eventKindOfNotice(kind),
      text: typeof payload.message === 'string' ? payload.message : '',
      at: typeof payload.at === 'number' ? new Date(payload.at).toISOString() : '',
    };
  }

  /** task_events：挂着等任务中心推来的要紧动静；有交回/卡住/失联/换人/出错就回来，超时回空清单。 */
  async function callTaskEvents(args) {
    const given = Array.isArray(args['taskIds']) ? args['taskIds'] : [];
    const taskIds = [];
    for (const item of given) {
      const taskId = typeof item === 'string' ? item.trim() : '';
      if (taskId !== '' && !taskIds.includes(taskId)) taskIds.push(taskId);
    }
    const timeoutSeconds = positiveNumber(args['timeoutSeconds'], EVENTS_TIMEOUT_SEC);
    const startedAt = waitNow();
    const deadline = startedAt + timeoutSeconds * 1000;
    const notices = createWaitNotices();
    let pushes = null;
    if (openPushStream !== null) {
      try {
        pushes = await openPushStream('', notices);
      } catch {
        pushes = null;
      }
    }
    pushes = watchWaitNotices(pushes, notices);
    const events = [];
    const seen = new Set();
    try {
      while (waitNow() < deadline) {
        const remaining = Math.max(1, deadline - waitNow());
        let frame = undefined;
        if (pushes !== null && typeof pushes.next === 'function') {
          const tick = Promise.resolve().then(() => waitSleep(Math.min(remaining, WAIT_EVERY_MS)));
          frame = await Promise.race([
            Promise.resolve()
              .then(() => pushes.next())
              .catch(() => undefined),
            tick,
          ]);
        } else {
          await waitSleep(Math.min(remaining, WAIT_EVERY_MS));
        }
        // 这一帧要是派活通知就自带正文，直接摊成事件。
        const fromFrame = eventFromFrame(frame, taskIds);
        if (fromFrame !== null) {
          const frameAlert = isRecord(fromFrame['watchAlert']) ? fromFrame['watchAlert'] : null;
          const key =
            fromFrame.kind === '预警' && frameAlert !== null
              ? frameAlert.taskId + '|预警|' + frameAlert.at + '|' + frameAlert.detail
              : fromFrame.taskId + '|' + fromFrame.kind + '|' + fromFrame.at;
          if (!seen.has(key)) {
            seen.add(key);
            events.push(fromFrame);
          }
        }
        for (const alert of notices.alerts()) {
          if (alert.taskId !== '' && taskIds.length > 0 && !taskIds.includes(alert.taskId))
            continue;
          const key = alert.taskId + '|预警|' + alert.at + '|' + alert.detail;
          if (seen.has(key)) continue;
          seen.add(key);
          events.push({
            taskId: alert.taskId,
            title: alert.taskId,
            kind: '预警',
            text: watchAlertLine(alert),
            at: alert.at,
            watchAlert: { ...alert },
          });
        }
        if (events.length === 0) {
          // 光有 task_changed 叫醒还不够：回头查一趟任务中心，把到了终态的活补成事件。
          let reply = null;
          try {
            reply = await sendCommand({
              pluginId: 'task-board',
              event: 'task-board/command',
              payload: { op: 'state' },
            });
          } catch {
            reply = null;
          }
          const center = reply?.states?.['task-board/state']?.state?.center;
          events.push(...eventsFromCenter(center, taskIds, seen, waitNow()));
        }
        if (events.length > 0) break;
      }
    } finally {
      if (pushes !== null && typeof pushes.close === 'function') pushes.close();
    }
    return {
      value: { events, waitedSeconds: Math.round((waitNow() - startedAt) / 1000) },
      isError: false,
    };
  }

  async function handleMessage(message) {
    if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
      return fail(0, -32600, 'Invalid Request');
    }
    const id = message['id'];
    if (id === null) {
      return fail(0, -32600, 'Invalid Request');
    }
    const isNotification = id === undefined;
    const method = message['method'];
    if (typeof method !== 'string') {
      return isNotification ? null : fail(id ?? 0, -32600, 'Invalid Request');
    }
    const params = isRecord(message['params']) ? message['params'] : {};

    if (method === 'notifications/initialized') {
      initialized = true;
      return null;
    }
    if (method === 'initialize') {
      if (typeof params['protocolVersion'] !== 'string') {
        return fail(id ?? 0, -32602, 'Invalid params');
      }
      return ok(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'feng-m9', version: '0.0.0' },
        instructions: [
          role === 'executor'
            ? '任务中心辅助蜂群：一次领一件，做完交，做不下去报卡住；要查用户的规矩和资料，用搜索笔记、读原文。'
            : '派活、查任务、发群消息，加上任务中心的发布、改、取消、验收、退回、换人；任务中心不自动派，成员只在你点名派（dispatch_task、task_reassign、发布时 dispatchNow）时开工；要查用户的规矩和资料，用搜索笔记、读原文。',
          ...(options.butler === true
            ? [
                '你现在是风的管家：只管风这个软件里的事。先用 butler_read_logs、butler_health_check、butler_acp_traffic 查清楚，再说怎么修；要改设置或开关插件，用 butler_change_setting、butler_toggle_plugin 放确认卡，等用户批了才算改好；不碰各家命令行的登录文件和用户的项目文件。',
              ]
            : []),
        ].join('\n'),
      });
    }
    if (method === 'ping') {
      return ok(id, {});
    }
    if (!initialized) {
      return fail(id ?? 0, -32600, '未初始化：先发 initialize 与 notifications/initialized');
    }
    if (method === 'tools/list') {
      return ok(id, { tools: TOOLS.filter((tool) => allowed.includes(tool.name)) });
    }
    if (method === 'tools/call') {
      const name = params['name'];
      if (typeof name !== 'string' || !allowed.includes(name)) {
        return fail(id ?? 0, -32602, `未知工具：${String(name)}。先看 tools/list 里能用的工具`);
      }
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      // 先按工具自己的定义查一遍参数：缺必填、类型不对、枚举不在范围、认不得的字段都当场回绝，
      // 不往下发命令，免得状态机静默吞掉（task_edit 把字段写在外层会白抬版本）。
      const argProblem = checkToolArgs(name, args);
      if (argProblem !== '') {
        return ok(id, toolResult({ error: `参数不对：${argProblem}` }, true));
      }
      try {
        // 资料库两件同时列在管家名单里，先按知识库那条线走，别误发给管家插件。
        if (KNOWLEDGE_TOOL_NAMES.includes(name)) {
          if (knowledge === null) {
            return ok(id, toolResult({ error: '这里连不上风，查不了知识库' }, true));
          }
          const built = knowledgeCommandFor(name, args);
          if (built.error !== undefined) return ok(id, toolResult({ error: built.error }, true));
          return ok(id, toolResult(await knowledge(built.command)));
        }
        if (BUTLER_TOOL_NAMES.includes(name)) {
          const { value, isError } = await callButler(name, args);
          return ok(id, toolResult(value, isError));
        }
        if (name in CENTER_ACTIONS) {
          const who = typeof args['who'] === 'string' ? args['who'].trim() : '';
          // 接岗、交岗都按本机身份认：调度工具顺带刷新动静带的是 owner，接岗时填别的名字会让
          // 在岗记录和刷新对不上，之后怎么干活都刷不上，5 分钟后被人当成没动静顶掉。
          const whoNote =
            name === 'commander_take' && who !== '' && who !== owner
              ? `按本机身份 ${owner} 登记：填的「${who}」不作数，顺带刷新动静只认本机身份`
              : '';
          const callArgs =
            name === 'commander_take' && who !== owner
              ? { ...args, who: owner }
              : name === 'commander_release' && who === ''
                ? { ...args, who: owner }
                : name === 'task_start' && who === ''
                  ? { ...args, who: owner }
                  : args;
          const { value, isError } = await callCenter(name, callArgs, whoNote);
          return ok(id, toolResult(value, isError));
        }
        if (name === 'task_wait') {
          const meta = isRecord(params['_meta']) ? params['_meta'] : {};
          const { value, isError } = await callTaskWait(args, meta['progressToken']);
          return ok(id, toolResult(value, isError));
        }
        if (name === 'task_wait_batch') {
          const { value, isError } = await callTaskWaitBatch(args);
          return ok(id, toolResult(value, isError));
        }
        if (name === 'task_events') {
          const { value, isError } = await callTaskEvents(args);
          return ok(id, toolResult(value, isError));
        }
        if (name === 'dispatch_task') {
          // 请求号：调用方带的就沿用，没带自己起一个。同一个号永远对应同一个任务号：
          // 超时后照回包重试时派活那边按号认出是同一笔，不会为同一件活另起第二条会话。
          const requestId = pickRequestId(args) || `mcp-dispatch-${randomUUID()}`;
          const askedTaskId = typeof args['taskId'] === 'string' ? args['taskId'] : '';
          const taskId =
            askedTaskId !== ''
              ? askedTaskId
              : (dispatchRequestTaskIds.get(requestId) ?? `mcp-${process.pid}-${Date.now()}`);
          dispatchRequestTaskIds.set(requestId, taskId);
          if (dispatchRequestTaskIds.size > 500) {
            const oldest = dispatchRequestTaskIds.keys().next().value;
            if (oldest !== undefined) dispatchRequestTaskIds.delete(oldest);
          }
          // 连不上后台就当场报错：不发命令、不写库、不记待写，免得任务进库却没人起会话。
          // 记下发命令的时刻：回执里的失败必须是这之后才记下的，上一次重派的旧失败不算。
          const sentAt = Date.now();
          let reply;
          try {
            reply = await sendDispatch(
              commandFor(name, { ...args, taskId, requestId }, conversationId),
            );
          } catch (error) {
            // 派活命令超时：管道那头已经换新连接、带同一个请求号补发过一次（server.mjs 的 withPipe），
            // 还是等不到风回话，就当场报失败带原因，别回一句「没确认」让调用方干等（2026-12-14
            // mcp-21592-1797262989525：命令没送进风，任务中心和日志都没有这件，task_wait 等了 30 分钟）。
            // 风其实收到了也不怕：带同一个请求号重派，派活认得出是同一笔，不会起第二条会话。
            if (!isWriteTimeout(error)) throw error;
            return ok(
              id,
              toolResult(
                {
                  taskId,
                  requestId,
                  status: 'failed',
                  error: `派活命令送了两次都没等到风回话（任务中心管道不通或风卡住了），没确认送到、也没起会话：${error instanceof Error ? error.message : String(error)}`,
                  note: '先用 query_task 按 taskId 看风那边有没有这件；没有就等风恢复后带同一个 requestId 重派，派活不会为同一笔另起第二条会话',
                },
                true,
              ),
            );
          }
          if (reply === DISPATCH_BACKEND_DOWN) {
            return ok(id, toolResult({ error: DISPATCH_OFFLINE_ERROR }, true));
          }
          const outcome = dispatchOutcome(reply, taskId, sentAt);
          // 基座回的是发命令那一刻的快照：派活的记录、排队、失败都还没写进去，这时说 sent 等于没说
          // （t2105 就是这样回了 sent，其实会话根本没起来）。没有派活记录就照实说「没确认」，
          // 派活那边 60 秒内没等到会话在跑会把「派出去没起来」写进失败、放回队里，task_wait 当场看得到。
          if (outcome.value.status === 'sent') {
            const confirmed = await confirmDispatch(taskId, sentAt);
            if (confirmed !== null) {
              return ok(id, toolResult(confirmed.value, confirmed.isError));
            }
            return ok(
              id,
              toolResult(
                {
                  taskId,
                  requestId,
                  status: 'failed',
                  error: `风收到了派活命令，但 ${Math.round(DISPATCH_CONFIRM_MS / 1000)} 秒内派活程序没留下任何记录：没记进任务中心、没排队、没起会话、也没报失败`,
                  note: '先用 query_task 按 taskId 再确认一次；还是没有就带同一个 requestId 重派，派活不会为同一笔另起第二条会话',
                },
                true,
              ),
            );
          }
          return ok(id, toolResult(outcome.value, outcome.isError));
        }
        if (name === 'query_task') {
          const askedReceipt = typeof args['requestId'] === 'string' && args['requestId'] !== '';
          const receiptCall = askedReceipt ? receiptRequestOf(args['requestId'], actor) : null;
          const reply = await sendCommand(
            receiptCall !== null ? receiptCall.command : commandFor(name, args, conversationId),
          );
          if (receiptCall !== null) {
            const { result } = centerResultOf(reply, receiptCall.requestId, centerReceipts);
            const found = isRecord(result) && result['found'] === true;
            const receiptValue = isRecord(result) ? result['result'] : null;
            return ok(
              id,
              toolResult(
                found
                  ? {
                      requestId: args['requestId'],
                      found: true,
                      result: isRecord(receiptValue) ? receiptValue : null,
                    }
                  : {
                      requestId: args['requestId'],
                      found: false,
                      error: '这个请求号还没查到结果：命令可能还在基座排队，稍后再查',
                    },
                !found,
              ),
            );
          }
          const { value, isError } = await boardOutcome(reply, args['taskId'], lookUpOne);
          return ok(id, toolResult(value, isError));
        }
        const reply = await sendCommand(commandFor(name, args, conversationId));
        return ok(id, toolResult(groupOutcome(reply)));
      } catch (error) {
        return ok(
          id,
          toolResult({ error: error instanceof Error ? error.message : String(error) }, true),
        );
      }
    }
    return isNotification ? null : fail(id ?? 0, -32601, `未知方法：${method}`);
  }

  return { handleMessage };
}
