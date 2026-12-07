import { CHAT_COMPOSER } from '../../host/contracts/chat-composer';
import { HEALTH, type HealthUiState } from '../../host/contracts/health';
import { createStore, useStore } from '../../host/kit/store';
import { useService } from '../../host/react';

import { canRecheck, EMPTY_HEALTH_STATE, sortRows } from './store';

const EMPTY_HEALTH_STORE = createStore<HealthUiState>(() => EMPTY_HEALTH_STATE);

function noop(): Promise<void> {
  return Promise.resolve();
}

export function useHealthState(): HealthUiState {
  const service = useService(HEALTH);
  return useStore(service?.store ?? EMPTY_HEALTH_STORE);
}

export function useHealthRun(): () => Promise<void> {
  const service = useService(HEALTH);
  return service?.run ?? noop;
}

/** 「问风怎么处理」填进输入框的话：没跑成说原因，有要处理的逐行列出来，不直接发。 */
export function askButlerText(state: HealthUiState): string {
  if (state.phase === 'failed') {
    return (
      '帮我看看体检为什么没做完：' +
      (state.error === '' ? '原因不明' : state.error) +
      '，接下来怎么处理？'
    );
  }
  const report = state.report;
  if (report === null) return '帮我看看这次体检结果';
  const rows = sortRows(report.rows).filter((row) => row.status !== '正常');
  if (rows.length === 0) return '帮我看看这次体检结果，都正常，可以干活';
  return '帮我看看体检里这几项：\n' + rows.map((row) => '- ' + row.line).join('\n');
}

/** 顶栏浮层和管家对话里的体检卡共用：同一份状态、同一个重查和「问风怎么处理」。 */
export function useHealthCard(): {
  readonly state: HealthUiState;
  readonly recheck: () => void;
  readonly askButler: () => void;
} {
  const state = useHealthState();
  const run = useHealthRun();
  const composer = useService(CHAT_COMPOSER);
  return {
    state,
    recheck: () => {
      if (canRecheck(state)) void run();
    },
    askButler: () => {
      composer?.askButler(askButlerText(state));
    },
  };
}
