/** M7 闸门插件：订阅 member/update 的 tool_call，命中规则就发 guard/hit 并强制进审批。 */
import { buildHit, evaluateAction, parseMemberUpdate } from '../rules.mjs';

const MEMBER_UPDATE_EVENT = 'member/update';
const GUARD_HIT_EVENT = 'guard/hit';
const GUARD_COMMAND_EVENT = 'guard/command';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const AUDIT_ENTRY_EVENT = 'audit/entry';
const PLUGIN_ID = 'guard';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function settingValues(settings) {
  if (isRecord(settings) && isRecord(settings.values)) {
    return settings.values;
  }
  if (typeof settings?.all === 'function') {
    const view = settings.all();
    if (isRecord(view) && isRecord(view.values)) {
      return view.values;
    }
  }
  return isRecord(settings) ? settings : {};
}

/** 每次拦动作前现读设置；读不到按开着算，宁可多拦。 */
function securityModeOn(ctx) {
  try {
    const settings = ctx?.['settings:service'];
    const value =
      typeof settings?.get === 'function'
        ? settings.get('security.mode')
        : settingValues(settings)['security.mode'];
    return value !== 'off';
  } catch {
    return true;
  }
}

let seq = 0;
function nextHitId() {
  seq += 1;
  return `guard-${Date.now().toString(36)}-${seq.toString(36)}`;
}

function emitAudit(ctx, taskId, hit) {
  ctx.emit(AUDIT_ENTRY_EVENT, {
    type: AUDIT_ENTRY_EVENT,
    pluginId: PLUGIN_ID,
    taskId,
    approvalId: '',
    kind: 'guard_hit',
    actor: 'guard',
    payload: {
      id: hit.id,
      category: hit.category,
      command: hit.command,
      paths: hit.paths,
      rule: hit.rule,
    },
    at: hit.at,
  });
}

function cardFor(hit, action) {
  const hardDelete =
    hit.category === 'delete' || hit.category === 'push' || hit.category === 'config';
  const isDelete = hit.category === 'delete';
  const isPush = hit.category === 'push';
  const isConfig = hit.category === 'config';
  return {
    id: `approval-${hit.id}`,
    taskId: hit.taskId,
    approvalId: `ap-${hit.id}`,
    source: 'guard',
    category: hit.category,
    command: hit.command,
    paths: hit.paths,
    workCopy: action.workCopy || '工作副本',
    reversible: !hardDelete,
    why: isDelete
      ? `这项操作触发了安全提醒（规则：${hit.rule}）：成员要删文件，删掉的东西进了回收站还能捞回来，直接删就找不回来，需要你确认后才能继续，不能由群成员悄悄执行。`
      : isPush
        ? `这项操作触发了安全提醒（规则：${hit.rule}）：成员要推送代码，推上去别人就能看到，撤不回来，需要你确认后才能继续，不能由群成员悄悄执行。`
        : isConfig
          ? `这项操作触发了安全提醒（规则：${hit.rule}）：成员要改配置，改了配置撤不回来，要自己改回去，需要你确认后才能继续，不能由群成员悄悄执行。`
          : `这项操作触发了安全提醒（规则：${hit.rule}），需要你确认后才能继续，不能由群成员悄悄执行。`,
    ifNot: isDelete
      ? '不换位置直接执行，改动可能收不回来。'
      : isPush
        ? '推上去别人就能看到，撤不回来。'
        : isConfig
          ? '改了配置撤不回来，要自己改回去。'
          : '不先拦下，可能超出这次任务允许的范围。',
    alternative: isDelete
      ? "删文件一律送回收站，不用 rm、del、Remove-Item、rimraf；送法：PowerShell 先 Add-Type -AssemblyName Microsoft.VisualBasic，再用 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删文件、DeleteDirectory('<路径>','OnlyErrorDialogs','SendToRecycleBin') 删目录。"
      : '请改在工作副本里允许操作的最小范围内再试。',
  };
}

export default async function apply(ctx) {
  const state = { enabled: true, hits: [] };

  function setEnabled(value) {
    state.enabled = value !== false;
    return state.enabled;
  }

  ctx.effect(() => {
    const stopUpdate = ctx.on(MEMBER_UPDATE_EVENT, (payload) => {
      if (!state.enabled || !securityModeOn(ctx)) {
        return;
      }
      const action = parseMemberUpdate(payload);
      if (action === null) {
        return;
      }
      const decision = evaluateAction(action, { enabled: state.enabled });
      if (!decision.blocked) {
        return;
      }
      const hit = buildHit(action, decision, nextHitId());
      state.hits.push(hit);
      ctx.emit(GUARD_HIT_EVENT, {
        type: GUARD_HIT_EVENT,
        pluginId: PLUGIN_ID,
        hit,
      });
      emitAudit(ctx, hit.taskId, hit);
      ctx.emit(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        op: 'enqueue',
        pluginId: 'approvals',
        card: cardFor(hit, action),
      });
    });

    const stopCommand = ctx.on(GUARD_COMMAND_EVENT, (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);
      if (op === 'setEnabled') {
        setEnabled(record['enabled']);
      } else if (op === 'state') {
        ctx.emit(GUARD_HIT_EVENT, {
          type: GUARD_HIT_EVENT,
          pluginId: PLUGIN_ID,
          enabled: state.enabled,
          hits: state.hits.map((item) => ({ ...item })),
        });
      }
    });
    return () => {
      stopUpdate?.();
      stopCommand?.();
    };
  }, 'guard:events');

  return undefined;
}
