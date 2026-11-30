/** M13 管家智能体状态：回答、待确认卡、服务商配置和插件开关。 */
import { ALLOWED_PLUGIN_IDS } from './allowlist.mjs';
import { normalizeProviderConfigs } from './providers.mjs';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

export function createButlerState(options = {}) {
  return {
    seq: 0,
    answer: '',
    pendingConfirmation: null,
    providers: normalizeProviderConfigs(options.providerConfigs),
    pluginToggles: Object.fromEntries(ALLOWED_PLUGIN_IDS.map((id) => [id, false])),
    lastResult: str(options.lastResult),
    lastError: str(options.lastError),
    secretState: 'idle',
  };
}

function copyCard(card) {
  return card === null || card === undefined ? null : { ...card };
}

export function viewState(state) {
  return {
    answer: str(state.answer),
    pendingConfirmation: copyCard(state.pendingConfirmation),
    providers: state.providers.map((provider) => ({ ...provider })),
    pluginToggles: { ...state.pluginToggles },
    lastResult: str(state.lastResult),
    lastError: str(state.lastError),
    secretState: str(state.secretState, 'idle'),
  };
}

export function setPendingConfirmation(state, plan) {
  if (!isRecord(plan) || plan.ok !== true) {
    throw new Error('待确认卡只能由 planConfirmation 的成功结果生成');
  }
  state.seq += 1;
  const card = {
    id: `butler-confirm-${state.seq}`,
    status: '待确认',
    createdAt: Date.now(),
    toolId: plan.toolId,
    confirmationRequired: plan.confirmationRequired,
    summary: plan.summary,
    settings: plan.settings.map((item) => ({ ...item })),
    paths: [...plan.paths],
    ...(typeof plan.pluginId === 'string' ? { pluginId: plan.pluginId } : {}),
    ...(typeof plan.enabled === 'boolean' ? { enabled: plan.enabled } : {}),
  };
  state.pendingConfirmation = card;
  return card;
}

export function clearPendingConfirmation(state) {
  const card = state.pendingConfirmation;
  state.pendingConfirmation = null;
  return card;
}
