/**
 * 风没开时的任务中心直写：连不上风的管道时，直接把改动写进任务库（数据文件夹「设置/settings.db」），
 * 不再记进待写文件。和 offline 桥同形状：sendCommand(command)。
 * 内部每次：@feng/store 的 openStore 打开设置库 → createTaskCenterStore（带已应用台账）
 * → center-service.mjs 的 createCenterService 跑同一套状态机
 * → 先 sweep 把到期没续租的标无响应（风没开这段时间没人扫，和在线那个定时器同一个函数）
 * → 跑这次命令 → 带 requestId 保存（同事务记台账）
 * → 关库。库文件不存在、表不存在、SQLITE_BUSY、任何异常都原样抛出，由调用方退回记待写。
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createTaskCenterStore, openStore } from '@feng/store';
import { createCenterService, RECENT_EVENT_LIMIT } from '../../task-board/center-service.mjs';

const require = createRequire(import.meta.url);
/**
 * 迁移脚本跟着 @feng/store 实际那份走：生产 node 解析到 dist（main 指向 dist/index.js），
 * 测试里 vitest 别名的只是模块图，createRequire 仍按 node 解析到同一处，迁移目录两边都是 dist/migrations。
 */
const STORE_MIGRATIONS_DIR = join(dirname(require.resolve('@feng/store')), 'migrations');
/** 和 offline 桥同一句：不是任务中心能直写的命令，别的人看不到这句。 */
const NOT_TASK_BOARD_MESSAGE =
  '风没开：这件只有风开着才能做（任务中心的查看和发布、改、作废、验收、退回、换人、关闭自动派给成员、打开自动派给成员风关着也能记）';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  return {
    async sendCommand(command) {
      const payload = isRecord(command?.payload) ? command.payload : {};
      const op = payload['op'];
      if (command?.pluginId !== 'task-board' || (op !== 'center' && op !== 'state')) {
        throw new Error(NOT_TASK_BOARD_MESSAGE);
      }
      const action = op === 'state' ? 'state' : String(payload['action'] ?? '');
      const requestId = String(payload['requestId'] ?? '');
      // 库不在就直写不了：先查再开，openStore 会自己建库，不能拿一个空库当成功。
      if (!existsSync(dbFile)) {
        throw new Error('任务中心存档不存在：' + dbFile);
      }
      const store = openStore(dbFile, STORE_MIGRATIONS_DIR);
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
          save: (tasks, meta, events) => tc.save(tasks, meta, events, saveLedgerId),
        };
        const service = createCenterService({ store: wrapped });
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
        // 回执形状和在线 task-board/server 的 centerCommand 一样：请求编号 + ok/error + 任务和卡片。
        const lastResult = {
          requestId,
          action,
          ok: result.ok,
          error: result.error,
          ...(result.returned === true ? { returned: true } : {}),
          ...(result.empty === true ? { empty: true } : {}),
          ...(result.task === undefined ? {} : { task: result.task }),
          ...(result.task === undefined ? {} : { card: service.card(result.task.id) }),
        };
        return {
          states: { 'task-board/state': { state: { center: { ...service.view(), lastResult } } } },
        };
      } finally {
        store.close();
      }
    },
  };
}
