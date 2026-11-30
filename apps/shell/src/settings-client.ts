import {
  isSettingsRestoreTarget,
  isSettingsView,
  TOKEN_HEADER,
  type SettingsPatchResult,
  type SettingsRestoreResult,
  type SettingsRestoreTarget,
  type SettingsView,
} from '@feng/contracts';

// 只跑在主进程：口令从握手快照里现取，不进渲染进程、不拼进 URL。
function headers(token: string, withBody: boolean): Record<string, string> {
  const base: Record<string, string> = { [TOKEN_HEADER]: token };
  if (withBody) {
    base['content-type'] = 'application/json';
  }
  return base;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`设置接口失败：HTTP ${response.status}`);
  }
  return JSON.parse(await response.text()) as unknown;
}

function viewOf(payload: unknown): SettingsView {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('设置接口返回的内容不对');
  }
  const view = (payload as Record<string, unknown>)['view'];
  if (!isSettingsView(view)) {
    throw new Error('设置接口返回的设置视图不对');
  }
  return view;
}

export async function getSettings(port: number, token: string): Promise<SettingsView> {
  const payload = await readJson(
    await fetch(`http://127.0.0.1:${port}/settings`, { headers: headers(token, false) }),
  );
  if (!isSettingsView(payload)) {
    throw new Error('设置接口返回的设置视图不对');
  }
  return payload;
}

export async function patchSettings(
  port: number,
  token: string,
  values: Readonly<Record<string, unknown>>,
): Promise<SettingsPatchResult> {
  const payload = await readJson(
    await fetch(`http://127.0.0.1:${port}/settings`, {
      method: 'PATCH',
      headers: headers(token, true),
      body: JSON.stringify(values),
    }),
  );
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('设置接口返回的内容不对');
  }
  const record = payload as Record<string, unknown>;
  return {
    view: viewOf(payload),
    applied: Array.isArray(record['applied']) ? (record['applied'] as string[]) : [],
    rejected: Array.isArray(record['rejected']) ? (record['rejected'] as []) : [],
  };
}

export async function restoreSettings(
  port: number,
  token: string,
  target?: SettingsRestoreTarget | string,
): Promise<SettingsRestoreResult> {
  const normalized =
    typeof target === 'string' ? ({ from: target } satisfies SettingsRestoreTarget) : target;
  if (normalized !== undefined && !isSettingsRestoreTarget(normalized)) {
    throw new Error('恢复范围不对');
  }
  const body = normalized === undefined ? undefined : JSON.stringify(normalized);
  const payload = await readJson(
    await fetch(`http://127.0.0.1:${port}/settings/restore`, {
      method: 'POST',
      headers: headers(token, body !== undefined),
      ...(body === undefined ? {} : { body }),
    }),
  );
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('设置接口返回的内容不对');
  }
  const snapshotPath = (payload as Record<string, unknown>)['snapshotPath'];
  return {
    view: viewOf(payload),
    snapshotPath: typeof snapshotPath === 'string' ? snapshotPath : '',
  };
}

export function restoreSetting(
  port: number,
  token: string,
  key: string,
): Promise<SettingsRestoreResult> {
  return restoreSettings(port, token, { scope: 'key', key });
}

export function restoreSettingsGroup(
  port: number,
  token: string,
  group: string,
): Promise<SettingsRestoreResult> {
  return restoreSettings(port, token, { scope: 'group', group });
}

export interface AuditRowView {
  readonly id: number;
  readonly taskId: string;
  readonly approvalId: string;
  readonly kind: string;
  readonly actor: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: number;
}

export async function queryAudit(
  port: number,
  token: string,
  taskId?: string,
): Promise<readonly AuditRowView[]> {
  const query = taskId === undefined ? '' : `?taskId=${encodeURIComponent(taskId)}`;
  const payload = await readJson(
    await fetch(`http://127.0.0.1:${port}/audit${query}`, { headers: headers(token, false) }),
  );
  if (!Array.isArray(payload)) {
    throw new Error('审计接口返回的内容不对');
  }
  return payload.filter((row: unknown): row is AuditRowView => {
    if (typeof row !== 'object' || row === null) {
      return false;
    }
    const record = row as Record<string, unknown>;
    return (
      typeof record['id'] === 'number' &&
      typeof record['taskId'] === 'string' &&
      typeof record['approvalId'] === 'string' &&
      typeof record['kind'] === 'string' &&
      typeof record['actor'] === 'string' &&
      typeof record['createdAt'] === 'number'
    );
  });
}
