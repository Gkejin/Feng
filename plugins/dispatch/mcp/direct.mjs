/* global process, setTimeout, clearTimeout */
/**
 * 风没开时的任务中心直写：连不上风的管道时，直接把改动写进任务库（数据文件夹「设置/settings.db」），
 * 不再记进待写文件。和 offline 桥同形状：sendCommand(command)。
 * 写操作前先探一次任务中心管道（最多等 1 秒）：后台在跑时它内存里那份才是准的，直写会把它盖掉、丢改动，
 * 所以连得上就不写，回一句「风后台在跑，改任务中心走管道」让调用方走管道；只读（查看）照旧放行。
 * 内部每次：@feng/store 的 openStore 打开设置库 → createTaskCenterStore（带已应用台账）
 * → center-service.mjs 的 createCenterService 跑同一套状态机
 * → 先 sweep 把到期没续租的标无响应（风没开这段时间没人扫，和在线那个定时器同一个函数）
 * → 跑这次命令 → 带 requestId 保存（同事务记台账）
 * → 关库。库文件不存在、表不存在、SQLITE_BUSY、任何异常都原样抛出，由调用方退回记待写。
 */
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { hostname, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import * as contracts from '@feng/contracts';
import { createTaskCenterStore, openStore } from '@feng/store';
import { createCenterService, RECENT_EVENT_LIMIT } from '../../task-board/center-service.mjs';
import { connectPipeBridge } from './server.mjs';

const require = createRequire(import.meta.url);
/**
 * 迁移脚本跟着 @feng/store 实际那份走：生产 node 解析到 dist（main 指向 dist/index.js），
 * 测试里 vitest 别名的只是模块图，createRequire 仍按 node 解析到同一处，迁移目录两边都是 dist/migrations。
 */
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
/** 后台在跑时直写会盖掉后台那份：明确回这一句，调用方照它走管道。 */
const BACKEND_RUNNING_MESSAGE = '风后台在跑，改任务中心走管道';
/** 探管道最多等多久：后台在跑一 connect 就通，连不上就是没开，不在这上面耗时间。 */
const PIPE_PROBE_TIMEOUT_MS = 1000;
/** 默认管道再探一次最多等多久：地址文件 pid 死了也照样问，两秒内有人答 state 才算后台在跑。 */
const PIPE_COMMAND_PROBE_TIMEOUT_MS = 2000;
/** 只读动作不改库：后台在跑也照旧直读，不必等管道。 */
const READ_ONLY_ACTIONS = new Set(['state', 'current']);

/** 离线待写文件名：和 offline.mjs 写的是同一个（契约里定死的名字）。 */
const TASK_JOURNAL_FILE = contracts.TASK_CENTER_JOURNAL_FILE ?? '任务中心待写.jsonl';

/**
 * 已应用台账清理期。台账用来认重放：待写文件在风打开前可能压很久，台账必须比它活得久，
 * 清早了会把还没补写的请求当成没做过、补写时再应用一遍。
 * 30 天是给待写文件留的余量；待写文件还在时一条都不清。
 */
const APPLIED_LEDGER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** 回执多槽只留最近这些条：回执给这一阵并发中的命令认领，不必长留。 */
const RECEIPT_SLOTS_LIMIT = 8;

/** 和 offline 桥同一句：不是任务中心能直写的命令，别的人看不到这句。 */
const NOT_TASK_BOARD_MESSAGE =
  '风没开：这件只有风开着才能做（任务中心的查看和发布、改、取消、验收、退回、换人、关闭自动派给成员、打开自动派给成员风关着也能记）';

/**
 * 客户端会连的那条管道：顺序和 server.mjs 的 defaultTaskMcpPipePath 一样（FENG_MCP_PIPE 最优先，
 * 其次照数据文件夹里基座写下的实际管道，都没有才按数据文件夹算），地址文件复用 contracts 里那份读法。
 * 构建产物落后于源码时没有这些助手，退回按主机和用户算的老名字。
 */
async function taskPipePath(dataDir) {
  const override = process.env['FENG_MCP_PIPE'];
  const identity = `${hostname()}\\${userInfo().username}`;
  const root = typeof dataDir === 'string' ? dataDir.trim() : '';
  const dataRoot = root === '' ? undefined : root;
  if (typeof contracts.clientTaskMcpPipePath === 'function') {
    return await contracts.clientTaskMcpPipePath(override, identity, dataRoot);
  }
  if (typeof contracts.resolveTaskMcpPipePath === 'function') {
    return contracts.resolveTaskMcpPipePath(override, identity, dataRoot);
  }
  return contracts.taskMcpPipeName(identity);
}

/** 连一下管道就知道后台在不在：连得上说明有后台在听，连不上或 1 秒内没通都算没开。 */
function pipeReachable(pipePath) {
  return new Promise((resolve) => {
    const socket = createConnection(pipePath);
    let settled = false;
    let timer = null;
    const finish = (reachable) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(reachable);
    };
    timer = setTimeout(() => finish(false), PIPE_PROBE_TIMEOUT_MS);
    socket.once('connect', () => {
      finish(true);
      socket.destroy();
    });
    socket.once('error', () => {
      finish(false);
      socket.destroy();
    });
  });
}

/**
 * 地址文件里的 pid 和管道名可能是死掉的开发版留下的；已装版后台还在默认管道上听着。
 * 用 server.mjs 那条管道桥按默认路径、空令牌连一次，发只读 state 探通；两秒内有人答就当后台在跑。
 * 连不上、不答、答得慢都当没开，照旧直写；不管哪条路，这次探通用出来的连接都关掉。
 */
async function pipeAnswersState() {
  let bridge = null;
  let settled = false;
  let timer = null;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('探任务中心管道超时')),
      PIPE_COMMAND_PROBE_TIMEOUT_MS,
    );
  });
  try {
    const answer = (async () => {
      const open = await connectPipeBridge(undefined, null, '');
      // 超时先到、连接才建好：当场关掉，别留一条挂着探通命令的管道。
      if (settled) {
        open.close();
        return false;
      }
      bridge = open;
      await open.sendCommand({
        pluginId: 'task-board',
        event: 'task-board/command',
        payload: { op: 'state' },
      });
      return true;
    })();
    return await Promise.race([answer, deadline]);
  } catch {
    return false;
  } finally {
    settled = true;
    clearTimeout(timer);
    bridge?.close();
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 清掉过了清理期的已应用台账。待写文件还在（还有离线改动没补写）就一条都不清：
 * 清了之后那几条补写时会被当成没做过，同一件事在库里落两遍。
 */
function pruneAppliedLedger(store, settingsDir, now) {
  const journal = join(settingsDir, TASK_JOURNAL_FILE);
  if (existsSync(journal) && statSync(journal).size > 0) return;
  store.db
    .prepare('DELETE FROM task_center_applied WHERE applied_at < ?')
    .run(now - APPLIED_LEDGER_RETENTION_MS);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** 和在线 task-board/server 同一套：角色怎么从命令里认。 */
function actorOf(payload) {
  const actor = isRecord(payload['actor']) ? payload['actor'] : {};
  const role = str(actor['role']);
  if (role === 'executor') {
    return { role, memberId: str(actor['memberId']), sessionId: str(actor['sessionId']) };
  }
  return ['scheduler', 'dispatcher', 'member'].includes(role)
    ? { role, memberId: str(actor['memberId']) }
    : { role: 'user' };
}

/**
 * 把一次命令在任务库里跑完：成功回在线形状的包，任何问题（库不在、表不在、被占、读不出）都抛出，
 * 由调用方退回原来的 offline 记待写。每次开库跑完就关，不留长事务。
 */
export function createDirectBridge({ dataDir }) {
  const settingsDir = join(dataDir, '设置');
  const dbFile = join(settingsDir, 'settings.db');
  /** 回执按请求编号分槽：两条命令并发时各占一格，后到的盖不掉先到的。 */
  const receiptSlots = new Map();
  return {
    async sendCommand(command) {
      const payload = isRecord(command?.payload) ? command.payload : {};
      const op = payload['op'];
      if (command?.pluginId !== 'task-board' || (op !== 'center' && op !== 'state')) {
        throw new Error(NOT_TASK_BOARD_MESSAGE);
      }
      const action = op === 'state' ? 'state' : String(payload['action'] ?? '');
      const requestId = String(payload['requestId'] ?? '');
      // 后台在跑（2026-12 起能脱离窗口常驻）时后台内存里那份才是准的：直写会把它盖掉、丢改动。
      // 写操作先探管道：地址文件那条连不上也可能是 pid 死了、已装版在默认管道上听着，
      // 所以再按 server.mjs 的默认路径空令牌发一条只读 state，有人答就不写；只读照旧。
      if (!READ_ONLY_ACTIONS.has(action)) {
        if (await pipeReachable(await taskPipePath(dataDir))) {
          throw new Error(BACKEND_RUNNING_MESSAGE);
        }
        if (await pipeAnswersState()) {
          throw new Error(BACKEND_RUNNING_MESSAGE);
        }
      }
      // 库不在就直写不了：先查再开，openStore 会自己建库，不能拿一个空库当成功。
      if (!existsSync(dbFile)) {
        throw new Error('任务中心存档不存在：' + dbFile);
      }
      const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
      // 服务提到 try 外：finally 里要在关库前 dispose 它，停掉异步核真/自动验收。
      let service = null;
      try {
        const tc = createTaskCenterStore(store);
        // 先整份验一遍读得出来：表不在、某行坏到读不了都算异常，交给调用方退回待写。
        tc.load();
        tc.recentEvents(RECENT_EVENT_LIMIT);
        // 台账编号：查询类命令没有 requestId，就不记台账。
        const ledgerId = requestId === '' ? undefined : requestId;
        // 带上请求编号，和任务、meta、事件同一个事务记进台账；回滚时一起回滚。
        // 扫过期租约那一次先不带：那是开库顺手做的，不是这条命令做的，不能把请求记成已应用。
        let saveLedgerId = ledgerId;
        const wrapped = {
          load: () => tc.load(),
          recentEvents: (limit, taskId) => tc.recentEvents(limit, taskId),
          // 透传 expected：直写也走行版本条件写，库里别处先改过这件就不让盖。
          save: (tasks, meta, events, _requestId, expected) =>
            tc.save(tasks, meta, events, saveLedgerId, expected),
        };
        service = createCenterService({ store: wrapped, backgroundTasks: false });
        // 台账里有过这个请求：上次已经直写成了，这次只认结果、不再跑一遍动作（免得重放记两遍）。
        const alreadyApplied = ledgerId !== undefined && tc.isApplied(ledgerId);
        // 风关着的时候在线那个定时 sweep 不在跑：开库先按当前时间（Date.now）扫一遍到期的租约，
        // 该标无响应的连任务、事件一起存下来，再跑这条命令。
        saveLedgerId = undefined;
        service.sweep();
        saveLedgerId = ledgerId;
        let result;
        if (alreadyApplied && action !== 'state') {
          result = { ok: true, error: '', events: [], changed: [] };
        } else if (action === 'pause' || action === 'resume') {
          result = service.setPaused(actorOf(payload), action === 'pause');
        } else if (action === 'state') {
          result = { ok: true, error: '', events: [], changed: [] };
        } else {
          result = service.act(
            action,
            actorOf(payload),
            isRecord(payload['input']) ? payload['input'] : {},
          );
        }
        // 清台账放在这一条命令写完以后：清理动到的是老记录，不影响这次的结果；清不动也不让命令失败。
        try {
          pruneAppliedLedger(store, settingsDir, Date.now());
        } catch {
          // 台账多留几行不碍事，不能因此把这条命令判成失败。
        }
        // 回执形状和在线 task-board/server 的 centerCommand 一样：请求编号 + ok/error + 任务和卡片。
        // 多槽 results：按请求编号各存各的，并发时谁也不用去抢那唯一一条 lastResult。
        const lastResult = {
          requestId,
          action,
          ok: result.ok,
          error: result.error,
          ...(result.returned === true ? { returned: true } : {}),
          ...(result.empty === true ? { empty: true } : {}),
          // 心跳回执带回上级指令（停命令、停会话）：命令行成员只认回执顶层的 watchCommand，漏了就收不到。
          ...(result.watchCommand == null ? {} : { watchCommand: result.watchCommand }),
          ...(result.task === undefined ? {} : { task: result.task }),
          ...(result.task === undefined
            ? {}
            : { card: service.card(result.task.id, payload['session']) }),
        };
        if (requestId !== '') {
          receiptSlots.set(requestId, lastResult);
          while (receiptSlots.size > RECEIPT_SLOTS_LIMIT) {
            const oldest = receiptSlots.keys().next();
            if (oldest.done === true) break;
            receiptSlots.delete(oldest.value);
          }
        }
        return {
          states: {
            'task-board/state': {
              state: {
                center: {
                  ...service.view(),
                  lastResult,
                  ...(receiptSlots.size === 0 ? {} : { results: Object.fromEntries(receiptSlots) }),
                },
              },
            },
          },
        };
      } finally {
        // 关库前先停掉后台任务：核真/自动验收还在跑的话别在已关的库上继续写。
        service?.dispose();
        store.close();
      }
    },
  };
}
