/**
 * M13 管家服务端：用 agent-core 跑智能体循环，接固定 6 个工具；写操作只进待确认状态。
 */
import { randomUUID } from 'node:crypto';
// 智能体内核连着各家模型的 SDK，几千个文件：等第一次真问管家时再装，不拖慢风打开（2026-12-01 量过插件装载里它最慢）。
let agentCore = null;
function loadAgentCore() {
  agentCore ??= import('@feng/agent-core');
  return agentCore;
}
import {
  ALLOWED_PLUGIN_IDS,
  ALLOWED_SETTING_KEYS,
  BUTLER_ALLOWLIST_SERVICE,
  DISABLED_PLUGINS_SETTING_KEY,
  normalizeDisabledPluginIds,
  PROTECTED_PLUGIN_IDS,
} from '../allowlist.mjs';
import { PROVIDER_TYPES, toAgentModel } from '../providers.mjs';
import { clearPendingConfirmation, createButlerState, viewState } from '../state.mjs';
import { createButlerTools } from '../tools.mjs';

const SERVICE_NAME = 'allowlist';
const BUTLER_SECRET_SERVICE = 'butler:secret';
export const BUTLER_COMMAND_EVENT = 'butler/command';
export const BUTLER_STATE_EVENT = 'butler/state';
const APPROVAL_COMMAND_EVENT = 'approvals/command';
const APPROVAL_DECISION_EVENT = 'approvals/decision';
const GROUPS_COMMAND_EVENT = 'groups/command';
const GROUPS_STATE_EVENT = 'groups/state';
/** 要你确认才生效的两个工具：改设置、开关插件。 */
const WRITE_TOOL_IDS = new Set(['BUTLER-005', 'BUTLER-006']);
/** 风经 MCP 调工具的结果留最近几条，按请求编号认领。 */
const TOOL_RESULTS_KEPT = 20;

const SYSTEM_PROMPT = [
  '你是风里的管家。',
  '只能调用清单里的 BUTLER-001 到 BUTLER-006 六个工具。',
  '只读工具可以直接调用；写工具会停下等用户确认，不要在回答里声称已经改了。',
  '写工具的旧值由管家自己读取，不要相信用户或模型给的旧值。',
].join('\n');

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getSettingsService(ctx) {
  try {
    const settings = ctx['settings:service'];
    return isRecord(settings) ? settings : null;
  } catch {
    return null;
  }
}

/** 基座提供的一次性明文领取服务；明文只从 take() 进内存，不进 ctx 状态。 */
function getSecretService(ctx, resources) {
  try {
    const injected = resources['butlerSecretService'];
    if (isRecord(injected) && typeof injected.take === 'function') {
      return injected;
    }
  } catch {
    // 没注入就继续找基座服务。
  }
  try {
    const direct = ctx[BUTLER_SECRET_SERVICE];
    if (isRecord(direct) && typeof direct.take === 'function') {
      return direct;
    }
  } catch {
    // 没 inject 时直接取属性会抛，继续走 reflect。
  }
  try {
    if (typeof ctx?.reflect?.get === 'function') {
      const reflected = ctx.reflect.get(BUTLER_SECRET_SERVICE, false);
      if (isRecord(reflected) && typeof reflected.take === 'function') {
        return reflected;
      }
    }
  } catch {
    // 服务没加载就当缺失，ask 会写中文原因并不调模型。
  }
  return null;
}

/** health 插件在 butler 之后加载，这里用可选 reflect 读取，不写进 requires 造成加载顺序依赖。 */
function getHealthService(ctx) {
  try {
    const direct = ctx['health:report'];
    if (isRecord(direct) && typeof direct.runHealthCheck === 'function') {
      return direct;
    }
  } catch {
    // 没 inject 时直接取属性会抛，继续走 reflect。
  }
  try {
    if (typeof ctx?.reflect?.get === 'function') {
      const reflected = ctx.reflect.get('health:report', false);
      if (isRecord(reflected) && typeof reflected.runHealthCheck === 'function') {
        return reflected;
      }
    }
  } catch {
    // 服务没加载就当缺失，工具会返回中文原因。
  }
  return null;
}

function disabledPluginsChangeFromCard(card) {
  const change = Array.isArray(card?.['settings']) ? card['settings'][0] : undefined;
  if (!isRecord(change) || change['key'] !== DISABLED_PLUGINS_SETTING_KEY) {
    return null;
  }
  const pluginId = card['pluginId'];
  const enabled = card['enabled'];
  if (typeof pluginId !== 'string' || !ALLOWED_PLUGIN_IDS.includes(pluginId)) {
    return null;
  }
  if (typeof enabled !== 'boolean' || (!enabled && PROTECTED_PLUGIN_IDS.includes(pluginId))) {
    return null;
  }
  if (!Array.isArray(change['newValue'])) {
    return null;
  }
  return { pluginId, enabled, newValue: normalizeDisabledPluginIds(change['newValue']) };
}

function firstText(value, fallback = '') {
  if (typeof value === 'string' && value !== '') {
    return value;
  }
  return fallback;
}

function extractAnswer(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      !isRecord(message) ||
      message['role'] !== 'assistant' ||
      !Array.isArray(message['content'])
    ) {
      continue;
    }
    const text = message['content']
      .filter(
        (part) => isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string',
      )
      .map((part) => part['text'])
      .join('\n')
      .trim();
    if (text !== '') {
      return text;
    }
  }
  return '';
}

function pickProvider(providers, name) {
  if (typeof name === 'string' && name !== '') {
    const found = providers.find((provider) => provider.name === name);
    if (found === undefined) {
      throw new Error(`还没添加名为「${name}」的模型服务，请先在设置里添加`);
    }
    return found;
  }
  if (providers.length === 0) {
    throw new Error('还没添加任何模型服务，暂时不能发起对话');
  }
  return providers[0];
}

function settingChangeFromCard(card) {
  const change = Array.isArray(card?.['settings']) ? card['settings'][0] : undefined;
  if (!isRecord(change)) {
    return null;
  }
  const key = change['key'];
  if (typeof key !== 'string' || !ALLOWED_SETTING_KEYS.includes(key)) {
    return null;
  }
  if (!('newValue' in change)) {
    return null;
  }
  return { key, newValue: change['newValue'] };
}

/** 单独导出给单测或宿主调用；默认 apply 会用插件 ctx 建一个实例。 */
export function createButlerRuntime(ctx, resources = {}) {
  const settings = getSettingsService(ctx);
  const providerConfigs = resources['butlerProviderConfigs'] ?? resources['providerConfigs'];
  const state = createButlerState({
    providerConfigs,
    lastResult: '主会话已就绪。',
  });

  let emitState;
  let runtimeDisposed = false;
  /** 风调工具的结果：请求编号 → 结果，最近 20 条。 */
  const toolResults = new Map();
  /** 挂在审批队列里的确认卡：审批编号 → 那次是在哪个会话里提的。 */
  const pendingApprovals = new Map();
  /** 当前这张确认卡的审批编号；界面直接确认/取消时据此清挂账。 */
  let activeApprovalId = null;
  /** 会话号 → 所属群：从 groups/state 抄一份，群消息按会话实际所属群写，不写死管家群。 */
  const sessionGroups = new Map();
  let stopGroupsState;
  if (typeof ctx.on === 'function') {
    stopGroupsState = ctx.on(GROUPS_STATE_EVENT, (payload) => {
      const view = isRecord(payload) && isRecord(payload['state']) ? payload['state'] : null;
      const sessions = view !== null && Array.isArray(view['sessions']) ? view['sessions'] : [];
      for (const session of sessions) {
        if (!isRecord(session)) continue;
        const id = firstText(session['id']);
        const groupId = firstText(session['groupId']);
        if (id !== '' && groupId !== '') sessionGroups.set(id, groupId);
      }
    });
  }
  let activeSecret = false;
  let stopTraffic;
  const trafficRecords = [];

  if (typeof ctx.on === 'function') {
    stopTraffic = ctx.on('acp/traffic', (payload) => {
      const frame = isRecord(payload) && 'frame' in payload ? payload['frame'] : payload;
      trafficRecords.push(frame);
      if (trafficRecords.length > 50) {
        trafficRecords.splice(0, trafficRecords.length - 50);
      }
    });
  }

  const emit = (payload) => {
    if (typeof ctx.emit === 'function') {
      ctx.emit(BUTLER_STATE_EVENT, payload);
    }
  };

  emitState = () => {
    emit({
      type: BUTLER_STATE_EVENT,
      pluginId: 'butler',
      state: { ...viewState(state), toolResults: [...toolResults.values()] },
    });
  };

  const tools = createButlerTools({
    state,
    settings,
    ctx,
    dataDir: resources['dataDir'],
    logDir: resources['butlerLogDir'],
    healthService: () => getHealthService(ctx),
    readAcpTraffic: stopTraffic === undefined ? undefined : () => trafficRecords.slice(-50),
    emitState: () => emitState(),
  });

  const secretFailureMessage = (state) => {
    if (state === 'unconfigured') {
      return '主会话的模型密钥未配置，不能调用模型。';
    }
    if (state === 'undecryptable') {
      return '主会话的模型密钥解不开，不能调用模型。';
    }
    if (state === 'nonce-invalid') {
      return '一次性密钥已被使用或不存在，不能调用模型。';
    }
    if (state === 'nonce-expired') {
      return '一次性密钥已经过期，不能调用模型。';
    }
    return '外壳没响应，拿不到主会话的模型密钥。';
  };

  const failAsk = (secretState, message) => {
    state.secretState = secretState;
    state.lastError = message;
    state.lastResult = '本轮没有调用模型。';
    emitState();
  };

  async function ask(payload) {
    if (state.pendingConfirmation !== null) {
      state.lastError = '还有一张待确认卡，请先确认或取消。';
      emitState();
      return;
    }
    const question = firstText(
      payload?.['question'] ?? payload?.['text'] ?? payload?.['input'] ?? payload?.['message'],
    );
    if (question === '') {
      state.lastError = 'ask 必须提供一句非空的话。';
      emitState();
      return;
    }

    state.answer = '';
    state.lastError = '';
    const injected = resources['butlerStreamFn'];
    const hasInjectedStream = typeof injected === 'function';
    let streamFn;
    let apiKey = null;
    try {
      const { Agent, getDefaultStreamFn } = await loadAgentCore();
      streamFn = hasInjectedStream ? injected : getDefaultStreamFn();
      const provider = pickProvider(state.providers, payload?.['provider']);
      const secretError = payload?.['secretError'];
      if (isRecord(secretError)) {
        const fromShell = secretError['state'];
        if (
          fromShell === 'unconfigured' ||
          fromShell === 'undecryptable' ||
          fromShell === 'shell-unavailable'
        ) {
          failAsk(fromShell, secretFailureMessage(fromShell));
          return;
        }
      }

      const secretService = getSecretService(ctx, resources);
      const nonce = payload?.['secretNonce'];
      if (secretService === null) {
        if (!hasInjectedStream) {
          failAsk('shell-unavailable', secretFailureMessage('shell-unavailable'));
          return;
        }
        state.secretState = 'injected-test';
      } else if (typeof nonce !== 'string' || nonce === '') {
        failAsk('nonce-invalid', secretFailureMessage('nonce-invalid'));
        return;
      } else {
        const taken = await secretService.take(nonce);
        if (!isRecord(taken) || taken['ok'] !== true) {
          const reason =
            isRecord(taken) && typeof taken['reason'] === 'string' ? taken['reason'] : '';
          const mapped =
            reason === 'nonce-expired'
              ? 'nonce-expired'
              : reason === 'nonce-invalid'
                ? 'nonce-invalid'
                : 'shell-unavailable';
          failAsk(mapped, secretFailureMessage(mapped));
          return;
        }
        if (typeof taken['plaintext'] !== 'string' || taken['plaintext'].length === 0) {
          failAsk('shell-unavailable', secretFailureMessage('shell-unavailable'));
          return;
        }
        apiKey = taken['plaintext'];
        activeSecret = true;
        state.secretState = 'available';
      }

      const agent = new Agent({
        initialState: {
          systemPrompt: SYSTEM_PROMPT,
          model: toAgentModel(provider),
          tools,
        },
        finishTurn: () => {
          return state.pendingConfirmation === null ? undefined : { action: 'end' };
        },
        getApiKey: () => apiKey ?? undefined,
        streamFn,
      });
      await agent.prompt(question);
      state.answer = extractAnswer(agent.state.messages);
      state.lastResult = '本轮智能体循环已结束。';
      if (state.pendingConfirmation !== null) {
        state.lastResult = '写操作已停下，等待用户确认。';
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      state.lastError = `智能体循环失败：${reason}`;
    } finally {
      apiKey = null;
      activeSecret = false;
    }
    emitState();
  }

  /** 确认卡落地（批了或取消）后清掉它在审批队列里的挂账，界面直接点确认/取消也不留残留。 */
  function clearApprovalLedger() {
    if (activeApprovalId !== null) {
      pendingApprovals.delete(activeApprovalId);
      activeApprovalId = null;
    }
  }

  async function confirm() {
    const card = state.pendingConfirmation;
    if (card === null) {
      state.lastError = '没有待确认的卡。';
      emitState();
      return;
    }
    if (card['toolId'] === 'BUTLER-005') {
      const change = settingChangeFromCard(card);
      if (change === null) {
        state.lastError = '待确认卡里的设置项不合法，不能确认。';
        emitState();
        return;
      }
      if (settings === null || typeof settings.set !== 'function') {
        state.lastError = '设置服务不可用，不能确认改设置。';
        emitState();
        return;
      }
      const result = settings.set(change.key, change.newValue);
      if (isRecord(result) && result['applied'] === false) {
        state.lastError = firstText(result['message'], `确认改设置失败：${change.key}`);
        emitState();
        return;
      }
    } else if (card['toolId'] === 'BUTLER-006') {
      const change = disabledPluginsChangeFromCard(card);
      if (change === null) {
        state.lastError = '待确认卡里的插件停用清单不合法，不能确认。';
        emitState();
        return;
      }
      if (settings === null || typeof settings.set !== 'function') {
        state.lastError = '设置服务不可用，不能确认开关插件。';
        emitState();
        return;
      }
      const result = settings.set(DISABLED_PLUGINS_SETTING_KEY, change.newValue);
      if (isRecord(result) && result['applied'] === false) {
        state.lastError = firstText(result['message'], '确认开关插件失败，停用清单没有更新。');
        emitState();
        return;
      }
      state.pluginToggles[change.pluginId] = change.enabled;
      state.lastResult = `已确认：${firstText(card['summary'])}；已写入停用清单，立即生效。`;
      state.lastError = '';
      clearPendingConfirmation(state);
      clearApprovalLedger();
      emitState();
      return;
    } else {
      state.lastError = `待确认卡的工具 ${String(card['toolId'])} 不能确认。`;
      emitState();
      return;
    }

    clearPendingConfirmation(state);
    clearApprovalLedger();
    state.lastResult = `已确认：${firstText(card['summary'])}`;
    state.lastError = '';
    emitState();
  }

  function cancel() {
    const card = clearPendingConfirmation(state);
    clearApprovalLedger();
    state.lastResult = card === null ? '没有待确认的卡。' : `已取消：${firstText(card['summary'])}`;
    state.lastError = '';
    emitState();
  }

  function rememberResult(requestId, ok, text) {
    toolResults.delete(requestId);
    toolResults.set(requestId, { requestId, ok, text });
    while (toolResults.size > TOOL_RESULTS_KEPT) {
      toolResults.delete(toolResults.keys().next().value);
    }
  }

  /** 在会话实际所属的群里说一句：你批了、没批，结果都让你看得到；查不到所属群就不写、回失败。 */
  function sayInButlerGroup(conversationId, text) {
    if (conversationId === '' || typeof ctx.emit !== 'function') return false;
    const groupId = sessionGroups.get(conversationId);
    if (groupId === undefined) {
      state.lastError = `没法在群里回话：会话 ${conversationId} 不在任何群里。`;
      emitState();
      return false;
    }
    ctx.emit(GROUPS_COMMAND_EVENT, {
      op: 'message',
      sessionId: conversationId,
      groupId,
      memberId: 'app',
      role: 'app',
      text,
      at: Date.now(),
    });
    return true;
  }

  /**
   * 管家群里的风经 MCP 调管家的工具：只读的当场给结果；改设置、开关插件生成待确认卡，
   * 挂进审批队列，卡出现在这段会话里，你批了才写入，不批就作废。
   */
  async function runTool(payload) {
    const requestId = firstText(payload['requestId']);
    if (requestId === '') {
      state.lastError = '主会话工具调用要带请求编号。';
      emitState();
      return;
    }
    const toolId = firstText(payload['tool']);
    const tool = tools.find((item) => item.name === toolId);
    if (tool === undefined) {
      rememberResult(requestId, false, `管家没有这个工具：${toolId}`);
      emitState();
      return;
    }
    if (WRITE_TOOL_IDS.has(toolId) && state.pendingConfirmation !== null) {
      rememberResult(
        requestId,
        false,
        `还有一张待确认卡没定：${firstText(state.pendingConfirmation['summary'])}。等用户批了或不批，再提下一件。`,
      );
      emitState();
      return;
    }
    const params = isRecord(payload['params']) ? payload['params'] : {};
    let result;
    try {
      result = await tool.execute(requestId, params);
    } catch (error) {
      rememberResult(
        requestId,
        false,
        `工具出错：${error instanceof Error ? error.message : String(error)}`,
      );
      emitState();
      return;
    }
    const content = Array.isArray(result?.content) ? result.content : [];
    const text = content
      .map((item) => (isRecord(item) && typeof item['text'] === 'string' ? item['text'] : ''))
      .join('\n');
    const ok = isRecord(result?.details) ? result.details['ok'] !== false : true;
    const card = state.pendingConfirmation;
    if (ok && WRITE_TOOL_IDS.has(toolId) && card !== null) {
      // 确认卡编号要全局唯一：热重载后 state.seq 从 1 重来，按卡片 id 编会跟旧卡撞号。
      const approvalId = `butler-${randomUUID()}`;
      const sessionId = firstText(payload['sessionId'], 'butler');
      const conversationId = firstText(payload['conversationId']);
      activeApprovalId = approvalId;
      pendingApprovals.set(approvalId, { conversationId });
      ctx.emit?.(APPROVAL_COMMAND_EVENT, {
        type: APPROVAL_COMMAND_EVENT,
        pluginId: 'approvals',
        op: 'enqueue',
        sessionId,
        card: {
          approvalId,
          taskId: conversationId || sessionId,
          source: 'member',
          type: 'approval',
          category: 'butler-fix',
          command: firstText(card['summary']),
          paths: Array.isArray(card['paths']) ? card['paths'].map(String) : [],
          workCopy: '',
          // 设置改了还能改回来，插件关了还能再开。
          reversible: true,
          why: `风要在主会话里修一处：${firstText(card['summary'])}`,
          ifNot: '不批的话，这一处不改，风会换个办法或停下来问你。',
          alternative: '风会换个办法或停下来问你。',
          merge: false,
          memberId: 'feng',
          conversationId,
          toolCallId: approvalId,
          title: firstText(card['summary']),
          toolKind: 'edit',
        },
      });
      rememberResult(
        requestId,
        true,
        `${text}\n确认卡已经放在管家群这段会话里，等用户批；批了才生效，这里先别说已经改好。`,
      );
      emitState();
      return;
    }
    rememberResult(requestId, ok, text);
    emitState();
  }

  /** 审批队列里管家那张卡定下来了：批了就照卡写入，不批就作废；在管家群里说一声结果。 */
  async function onDecision(payload) {
    const approvalId = isRecord(payload) ? firstText(payload['approvalId']) : '';
    const pending = pendingApprovals.get(approvalId);
    if (pending === undefined) return;
    pendingApprovals.delete(approvalId);
    const summary = firstText(state.pendingConfirmation?.['summary']);
    if (payload['allowed'] === true) {
      await confirm();
      sayInButlerGroup(
        pending.conversationId,
        state.lastError === '' ? `已按你的确认改好：${summary}` : `没改成：${state.lastError}`,
      );
      return;
    }
    cancel();
    sayInButlerGroup(pending.conversationId, `你没批，这一处没改：${summary}`);
  }

  async function handleCommand(payload) {
    if (!isRecord(payload)) {
      state.lastError = 'butler/command 的 payload 必须是对象。';
      emitState();
      return;
    }
    const command = firstText(
      payload['op'] ?? payload['command'] ?? payload['action'] ?? payload['type'],
    );
    if (command === 'ask') {
      await ask(payload);
      return;
    }
    if (command === 'confirm') {
      await confirm();
      return;
    }
    if (command === 'cancel') {
      cancel();
      return;
    }
    if (command === 'tool') {
      await runTool(payload);
      return;
    }
    if (command === 'state' || command === 'summary') {
      emitState();
      return;
    }
    state.lastError = `未知指令：${command}`;
    emitState();
  }

  function dispose() {
    if (runtimeDisposed) {
      return;
    }
    runtimeDisposed = true;
    if (typeof stopTraffic === 'function') {
      stopTraffic();
    }
    if (typeof stopGroupsState === 'function') {
      stopGroupsState();
    }
  }

  return {
    state,
    tools,
    emitState,
    handleCommand,
    onDecision,
    dispose,
    hasActiveSecret: () => activeSecret,
    providerTypes: PROVIDER_TYPES,
    trafficRecords,
  };
}

export default function apply(ctx, resources) {
  const runtime = createButlerRuntime(ctx, resources);
  const provided =
    resources !== null && typeof resources === 'object' && typeof resources.provide === 'function'
      ? resources.provide(SERVICE_NAME, BUTLER_ALLOWLIST_SERVICE)
      : null;

  let stopCommand;
  let stopDecision;
  if (typeof ctx.on === 'function') {
    stopCommand = ctx.on(BUTLER_COMMAND_EVENT, (payload) => {
      void runtime.handleCommand(payload).catch((error) => {
        runtime.state.lastError = error instanceof Error ? error.message : String(error);
        runtime.emitState();
      });
    });
    stopDecision = ctx.on(APPROVAL_DECISION_EVENT, (payload) => {
      void runtime.onDecision(payload).catch((error) => {
        runtime.state.lastError = error instanceof Error ? error.message : String(error);
        runtime.emitState();
      });
    });
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (typeof stopCommand === 'function') {
        stopCommand();
      }
      if (typeof stopDecision === 'function') {
        stopDecision();
      }
      runtime.dispose();
    });
  }

  return () => {
    if (typeof stopCommand === 'function') {
      stopCommand();
    }
    if (typeof stopDecision === 'function') {
      stopDecision();
    }
    runtime.dispose();
    if (
      provided !== null &&
      typeof provided === 'object' &&
      typeof provided.dispose === 'function'
    ) {
      provided.dispose();
    }
  };
}
