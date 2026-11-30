/**
 * render-run 插件服务端（M6）：订阅 ACP 事件，按会话维护执行条状态，
 * 并把排队/插话、编辑重发、检查点还原、按步重跑接到驱动与检查点上。
 * 附件跟着你那句话一起发（对话插件拼进正文），路径由宿主直接打开，都不经这里。
 *
 * 纯状态逻辑在 ../state.mjs；本文件只做事件/命令接线，不执行真实命令、不打开编辑器。
 */
import { ACP_DRIVER_PLUGIN_ID, PLUGIN_TARGET_FIELD } from '@feng/contracts';
import {
  buildRestoreMenu,
  clearDeterminacy,
  createRunState,
  DETERMINACY_LEVELS,
  editResend,
  projectUpdate,
  recordStep,
  rerunStep,
  setDeterminacy,
  UPDATE_KINDS,
} from '../state.mjs';

const MEMBER_UPDATE_EVENT = 'member/update';
const USAGE_UPDATED_EVENT = 'usage/updated';
const CONTEXT_COMPACTED_EVENT = 'context/compacted';
const MEMBER_ATTENTION_EVENT = 'member/attention';
const CHECKPOINT_CREATED_EVENT = 'checkpoint/created';
const CHECKPOINT_RESTORED_EVENT = 'checkpoint/restored';
const ACP_STATE_EVENT = 'acp/state';
const ACP_COMMAND_EVENT = 'acp/command';
const RENDER_RUN_COMMAND_EVENT = 'render-run/command';
const RENDER_RUN_STATE_EVENT = 'render-run/state';
const PLUGIN_ID = 'render-run';
const DEFAULT_SESSION = 'idle';

function asRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function newSession(sessionId) {
  return {
    sessionId,
    state: createRunState(),
    checkpoints: [],
    restores: [],
    acp: null,
  };
}

export default async function apply(ctx) {
  const sessions = new Map();

  function sessionFor(payload) {
    const record = asRecord(payload);
    const id = str(record['sessionId'], DEFAULT_SESSION);
    let session = sessions.get(id);
    if (session === undefined) {
      session = newSession(id);
      sessions.set(id, session);
    }
    return session;
  }

  function emitState(session) {
    const state = {
      sessionId: session.sessionId,
      bars: session.state.bars.map((bar) => ({ ...bar })),
      grouped: groupBars(session.state.bars),
      steps: session.state.steps.map((step) => ({ ...step, resends: [...step.resends] })),
      restoreMenu: session.state.restoreMenu.map((entry) => ({ ...entry })),
      restores: session.restores.map((entry) => ({ ...entry })),
      determinacy: session.state.determinacy,
      summary: session.state.summary,
      checkpoints: session.checkpoints.map((entry) => ({ ...entry })),
      acp: session.acp === null ? null : { ...session.acp },
    };
    ctx.emit(RENDER_RUN_STATE_EVENT, {
      type: RENDER_RUN_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state,
    });
  }

  function groupBars(bars) {
    const grouped = {};
    for (const kind of UPDATE_KINDS) {
      grouped[kind] = bars.filter((bar) => bar.kind === kind).length;
    }
    return grouped;
  }

  function citationResolver() {
    const reflect = asRecord(ctx['reflect']);
    const getter = reflect['get'];
    const service =
      typeof getter === 'function' ? asRecord(getter.call(reflect, 'memory:citations', false)) : {};
    if (typeof service['resolve'] !== 'function') {
      return undefined;
    }
    return (blockId) => service['resolve'](blockId);
  }

  function sendPrompt(session, text) {
    ctx.emit(ACP_COMMAND_EVENT, {
      type: ACP_COMMAND_EVENT,
      [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
      op: 'prompt',
      sessionId: session.sessionId,
      text,
    });
  }

  ctx.effect(() => {
    const stopUpdate = ctx.on(MEMBER_UPDATE_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const kind = str(record['kind'], 'config');
      // usage / compaction 由专门事件补充，避免同一条更新画两根条。
      if (kind === 'usage' || kind === 'compaction') {
        emitState(session);
        return;
      }
      const text = str(record['text']);
      projectUpdate(
        session.state,
        { kind, text, raw: str(record['raw'], text) },
        { resolve: citationResolver() },
      );
      emitState(session);
    });

    const stopUsage = ctx.on(USAGE_UPDATED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const used = typeof record['used'] === 'number' ? record['used'] : 0;
      const size = typeof record['size'] === 'number' ? record['size'] : 0;
      const existing = [...session.state.bars].reverse().find((bar) => bar.kind === 'usage');
      if (existing !== undefined) {
        existing.used = used;
        existing.size = size;
      } else {
        projectUpdate(session.state, {
          kind: 'usage',
          text: `用量 ${String(used)}/${String(size)}`,
          raw: JSON.stringify(record),
          used,
          size,
        });
      }
      emitState(session);
    });

    const stopCompacted = ctx.on(CONTEXT_COMPACTED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const summary = str(record['summary']);
      const existing = [...session.state.bars].reverse().find((bar) => bar.kind === 'compaction');
      if (existing !== undefined) {
        existing.body = summary;
        existing.raw = summary;
      } else {
        projectUpdate(session.state, {
          kind: 'compaction',
          text: summary,
          raw: summary,
          compactionId: str(record['compactionId']),
        });
      }
      emitState(session);
    });

    const stopAttention = ctx.on(MEMBER_ATTENTION_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const reason = str(record['reason'], 'completed');
      if (reason === 'completed') {
        setDeterminacy(session.state, 'certain', str(record['title']));
      } else {
        clearDeterminacy(session.state);
      }
      emitState(session);
    });

    const stopCheckpointCreated = ctx.on(CHECKPOINT_CREATED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const checkpoint = {
        id: str(record['id']),
        round: typeof record['round'] === 'number' ? record['round'] : 0,
        state: record['state'],
      };
      const index = session.checkpoints.findIndex((item) => item.id === checkpoint.id);
      if (index >= 0) {
        session.checkpoints[index] = checkpoint;
      } else {
        session.checkpoints.push(checkpoint);
      }
      session.state.restoreMenu = buildRestoreMenu(session.checkpoints);
      emitState(session);
    });

    const stopRestored = ctx.on(CHECKPOINT_RESTORED_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const restoredState = asRecord(record['state']);
      const entry = {
        id: str(record['id']),
        mode: str(record['mode'], 'both'),
        round: typeof record['round'] === 'number' ? record['round'] : 0,
        code: str(restoredState['code']),
        conversationLength: Array.isArray(restoredState['conversation'])
          ? restoredState['conversation'].length
          : 0,
      };
      session.restores.push(entry);
      setDeterminacy(session.state, 'certain', `已还原检查点 ${entry.id}（${entry.mode}）`);
      emitState(session);
    });

    // 驱动把轮次、代码、对话放在事件的 state 里；以前读顶层，三项永远是 0 和空
    const stopAcpState = ctx.on(ACP_STATE_EVENT, (payload) => {
      const record = asRecord(payload);
      const session = sessionFor(record);
      const view = asRecord(record['state']);
      session.acp = {
        round: typeof view['round'] === 'number' ? view['round'] : 0,
        code: str(view['code']),
        conversationLength: Array.isArray(view['conversation']) ? view['conversation'].length : 0,
      };
      emitState(session);
    });

    return () => {
      stopUpdate?.();
      stopUsage?.();
      stopCompacted?.();
      stopAttention?.();
      stopCheckpointCreated?.();
      stopRestored?.();
      stopAcpState?.();
    };
  }, 'render-run:events');

  ctx.effect(() => {
    const stopCommand = ctx.on(RENDER_RUN_COMMAND_EVENT, (payload) => {
      const record = asRecord(payload);
      const op = str(record['op']);
      const session = sessionFor(record);

      if (op === 'state') {
        // 只读快照，不改状态。
      } else if (op === 'editResend') {
        const changed = editResend(session.state, str(record['stepId']), str(record['text']));
        if (changed !== null) {
          sendPrompt(session, str(changed.params['text']));
        }
      } else if (op === 'restore') {
        ctx.emit(ACP_COMMAND_EVENT, {
          type: ACP_COMMAND_EVENT,
          [PLUGIN_TARGET_FIELD]: ACP_DRIVER_PLUGIN_ID,
          op: 'restore',
          sessionId: session.sessionId,
          id: str(record['id']),
          mode: str(record['mode'], 'both'),
        });
      } else if (op === 'rerun') {
        const stepId = str(record['stepId']);
        const patch = asRecord(record['patch']);
        const calls = rerunStep(session.state, stepId, patch, (result) => {
          sendPrompt(session, `按步重跑 ${String(result.stepId)}：${str(result.params['text'])}`);
        });
        if (calls === 0) {
          return;
        }
      } else if (op === 'rerunAll') {
        // 整轮重跑是次级动作：不重写旧执行条，让成员新开一轮。
        sendPrompt(session, '整轮重跑');
      } else if (op === 'recordStep') {
        recordStep(session.state, record['step'] ?? record);
      } else if (op === 'determinacy') {
        const level = str(record['level']);
        setDeterminacy(
          session.state,
          DETERMINACY_LEVELS.includes(level) ? level : 'uncertain',
          str(record['summary']),
        );
      } else {
        return;
      }
      emitState(session);
    });
    return () => {
      stopCommand?.();
    };
  }, 'render-run:commands');

  // 装载后发一次快照，让壳侧 debug 立刻能看到 render-run 已上线。
  emitState(sessionFor({ sessionId: DEFAULT_SESSION }));
  return undefined;
}
