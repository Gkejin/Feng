import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve, sep } from 'node:path';
import {
  isKnownSetting,
  isSettingsRestoreTarget,
  SETTING_DEFINITIONS,
  type SettingsView,
} from '@feng/contracts';
import type { SettingsService } from '@feng/store';
import type { RateLimiter } from './rate-limit';
import { log } from './log';
import { APP_ORIGIN, BODY_TOO_LARGE, inspectRequestSource, readJsonObject } from './request-guard';

export const SETTINGS_PATH = '/settings';
export const SETTINGS_RESTORE_PATH = '/settings/restore';
let snapshotSequence = 0;
export { APP_ORIGIN };

type SettingsWithRequestId = SettingsService & {
  setMany(
    values: Readonly<Record<string, unknown>>,
    requestId?: string | null,
  ): ReturnType<SettingsService['setMany']>;
};

export interface SettingsRouteOptions {
  readonly settings: SettingsService;
  readonly snapshotDir: string;
  readonly rateLimiter?: RateLimiter;
  onChange?(view: SettingsView, requestId: string | null): Promise<void> | void;
}

export function isSettingsPath(pathname: string): boolean {
  return pathname === SETTINGS_PATH || pathname === SETTINGS_RESTORE_PATH;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function fail(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

function withinDir(candidate: string, dir: string): boolean {
  const root = resolve(dir);
  return resolve(candidate).startsWith(root + sep);
}

function snapshotBeforeRestore(options: SettingsRouteOptions): string {
  const payload = options.settings.snapshotBestValid();
  mkdirSync(options.snapshotDir, { recursive: true });
  snapshotSequence += 1;
  const snapshotPath = resolve(
    options.snapshotDir,
    `settings-snapshot-${Date.now()}-${snapshotSequence}.json`,
  );
  writeFileSync(snapshotPath, payload, 'utf8');
  return snapshotPath;
}

export function handleSettingsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: SettingsRouteOptions,
): void {
  // 来源校验与基座其他路由共用同一套判定（request-guard），不再各写一份。
  const source = inspectRequestSource(request);
  if (source === 'bad-host') {
    fail(response, 403, 'bad-host', '请求不是从本机接口发来的');
    return;
  }
  if (source === 'bad-origin') {
    fail(response, 403, 'bad-origin', '页面来源不被允许');
    return;
  }
  const clientKey = request.socket.remoteAddress ?? 'unknown';
  if (options.rateLimiter !== undefined && !options.rateLimiter.allow(clientKey)) {
    fail(response, 429, 'rate-limited', '请求太频繁，稍后再试');
    return;
  }

  if (pathname === SETTINGS_PATH && request.method === 'GET') {
    sendJson(response, 200, options.settings.all());
    return;
  }
  if (pathname === SETTINGS_PATH && request.method === 'PATCH') {
    void patchSettings(request, response, options);
    return;
  }
  if (pathname === SETTINGS_RESTORE_PATH && request.method === 'POST') {
    void restoreSettings(request, response, options);
    return;
  }
  fail(response, 405, 'method-not-allowed', '设置接口不支持这个请求');
}

async function patchSettings(
  request: IncomingMessage,
  response: ServerResponse,
  options: SettingsRouteOptions,
): Promise<void> {
  const body = await readJsonObject(request);
  if (body === BODY_TOO_LARGE) {
    fail(response, 413, 'body-too-large', '请求体太大');
    return;
  }
  if (body === null) {
    fail(response, 400, 'bad-request', '请求体不是 JSON 对象');
    return;
  }
  const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : null;
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'requestId') {
      values[key] = value;
    }
  }
  const result = (options.settings as SettingsWithRequestId).setMany(values, requestId);
  const view = options.settings.all();
  if (result.applied.length > 0) {
    // 装卸排在链上：等这一轮做完再回包，界面拿到的状态才是装卸后的。
    await options.onChange?.(view, requestId);
  }
  sendJson(response, 200, { view, applied: result.applied, rejected: result.rejected });
}

async function restoreSettings(
  request: IncomingMessage,
  response: ServerResponse,
  options: SettingsRouteOptions,
): Promise<void> {
  const body = await readJsonObject(request);
  if (body === BODY_TOO_LARGE) {
    fail(response, 413, 'body-too-large', '请求体太大');
    return;
  }
  if (body === null) {
    fail(response, 400, 'bad-request', '请求体不是 JSON 对象');
    return;
  }
  try {
    let snapshotPath: string;
    let skipped: ReturnType<SettingsService['restoreFromSnapshot']>['skipped'] = [];
    const requestId = typeof body['requestId'] === 'string' ? body['requestId'] : null;
    const target = Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'requestId'));
    const normalized = Object.keys(target).length === 0 ? { scope: 'all' } : target;
    if (!isSettingsRestoreTarget(normalized)) {
      fail(response, 400, 'bad-restore-target', '恢复范围不对');
      return;
    }
    if ('from' in normalized) {
      const from = normalized.from;
      if (!withinDir(from, options.snapshotDir)) {
        fail(response, 400, 'bad-snapshot-path', '快照路径不在产物目录内');
        return;
      }
      const restored = options.settings.restoreFromSnapshot(readFileSync(from, 'utf8'));
      skipped = restored.skipped;
      snapshotPath = from;
    } else {
      if (normalized.scope === 'key' && !isKnownSetting(normalized.key)) {
        fail(response, 400, 'bad-restore-target', `不认识的设置项：${normalized.key}`);
        return;
      }
      if (
        normalized.scope === 'group' &&
        !SETTING_DEFINITIONS.some((item) => item.group === normalized.group)
      ) {
        fail(response, 400, 'bad-restore-target', `没有这个设置分组：${normalized.group}`);
        return;
      }
      snapshotPath = snapshotBeforeRestore(options);
      if (normalized.scope === 'key') {
        options.settings.reset(normalized.key);
      } else if (normalized.scope === 'group') {
        options.settings.resetGroup(normalized.group);
      } else {
        options.settings.resetAll();
      }
    }
    const view = options.settings.all();
    void options.onChange?.(view, requestId);
    sendJson(response, 200, { snapshotPath, view, skipped });
  } catch (error: unknown) {
    log.error('base:settings', error);
    fail(response, 400, 'restore-failed', '恢复设置失败');
  }
}
