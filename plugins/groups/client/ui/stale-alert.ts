/**
 * 群聊停滞提醒：会话在回话却几分钟没有新事件时，后台发 groups/running-stale-alert（只提醒、不中止）。
 * 这里认事件、记在哪条对话上；有新事件、点了停止、或那条对话不在回话了就收起。
 */

import { GROUPS_RUNNING_STALE_ALERT_EVENT } from '@feng/contracts';

export const RUNNING_STALE_ALERT_EVENT = GROUPS_RUNNING_STALE_ALERT_EVENT;

export interface StaleAlert {
  readonly memberId: string;
  readonly silentMs: number;
}

export type StaleAlerts = Readonly<Record<string, StaleAlert>>;

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 认出一条停滞提醒：带对话编号的才算，回 [对话编号, 提醒]；认不出回 null。 */
export function parseStaleAlert(event: unknown): readonly [string, StaleAlert] | null {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return null;
  const record = event as Record<string, unknown>;
  const sessionId = str(record['sessionId']) || str(record['conversationId']);
  if (sessionId === '') return null;
  const silent = record['silentMs'];
  return [
    sessionId,
    {
      memberId: str(record['memberId']),
      silentMs: typeof silent === 'number' && Number.isFinite(silent) ? Math.max(0, silent) : 0,
    },
  ];
}

/** 记上一条；同一条对话后来的盖掉先来的。 */
export function withStaleAlert(
  alerts: StaleAlerts,
  sessionId: string,
  alert: StaleAlert,
): StaleAlerts {
  return { ...alerts, [sessionId]: alert };
}

/** 收起一条对话的提醒；本来没有原样返回，免得白白重画。 */
export function withoutStaleAlert(alerts: StaleAlerts, sessionId: string): StaleAlerts {
  if (!(sessionId in alerts)) return alerts;
  const next = { ...alerts };
  delete next[sessionId];
  return next;
}

/** 窄条上那句：「风 3 分钟没有新进展，还在跑」；名字没有就说「成员」。 */
export function staleAlertText(alert: StaleAlert, name: string): string {
  const minutes = Math.max(1, Math.floor(alert.silentMs / 60_000));
  return `${name === '' ? '成员' : name} ${String(minutes)} 分钟没有新进展，还在跑`;
}
