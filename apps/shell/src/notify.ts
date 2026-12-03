import type { SettingsView } from '@feng/contracts';

export type NotifyMode = 'never' | 'background' | 'always';

export interface NotifySettings {
  readonly mode: NotifyMode;
  readonly sound: boolean;
  readonly quietHours: string;
  readonly taskCompletion: boolean;
}

export interface NotifyContext {
  readonly background: boolean;
  readonly taskComplete: boolean;
  readonly now: Date;
}

export interface NotifyRequest {
  readonly title: string;
  readonly body: string;
  readonly taskComplete: boolean;
  readonly background?: boolean;
}

export interface NotificationOptions {
  readonly title: string;
  readonly body: string;
  readonly silent: boolean;
}

export interface NotificationLike {
  show(): void;
}

export type NotificationFactory = (options: NotificationOptions) => NotificationLike;

const QUIET_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function parseQuietHours(value: string): { start: number; end: number } | null {
  const match = QUIET_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const [, startHour, startMinute, endHour, endMinute] = match;
  if (
    startHour === undefined ||
    startMinute === undefined ||
    endHour === undefined ||
    endMinute === undefined
  ) {
    return null;
  }
  return {
    start: Number(startHour) * 60 + Number(startMinute),
    end: Number(endHour) * 60 + Number(endMinute),
  };
}

export function isWithinQuietHours(now: Date, quietHours: string): boolean {
  const span = parseQuietHours(quietHours);
  if (span === null) {
    return false;
  }
  const minute = now.getHours() * 60 + now.getMinutes();
  return span.start <= span.end
    ? minute >= span.start && minute < span.end
    : minute >= span.start || minute < span.end;
}

export function settingsFromValues(values: Readonly<Record<string, unknown>>): NotifySettings {
  const mode = values['notify.mode'];
  const sound = values['notify.sound'];
  const quietHours = values['notify.quietHours'];
  const taskCompletion = values['notify.taskCompletion'];
  return {
    mode: mode === 'never' || mode === 'background' || mode === 'always' ? mode : 'always',
    sound: typeof sound === 'boolean' ? sound : true,
    quietHours:
      typeof quietHours === 'string' && parseQuietHours(quietHours) !== null ? quietHours : 'off',
    taskCompletion: typeof taskCompletion === 'boolean' ? taskCompletion : true,
  };
}

export function settingsFromView(view: SettingsView): NotifySettings {
  return settingsFromValues(view.values);
}

export function shouldNotify(settings: NotifySettings, context: NotifyContext): boolean {
  if (settings.mode === 'never') {
    return false;
  }
  if (settings.mode === 'background' && !context.background) {
    return false;
  }
  if (context.taskComplete && !settings.taskCompletion) {
    return false;
  }
  return !isWithinQuietHours(context.now, settings.quietHours);
}

export interface Notifier {
  updateSettings(values: Readonly<Record<string, unknown>>): void;
  setQuiet(quiet: boolean): void;
  notify(request: NotifyRequest): boolean;
}

const DEDUP_WINDOW_MS = 10 * 1000;

/** 壳侧通知出口：判定与构造参数都在这里，测试可注入假 Notification，不真弹系统通知。 */
export function createNotifier(
  factory: NotificationFactory,
  initial: NotifySettings = settingsFromValues({}),
  now: () => Date = () => new Date(),
): Notifier {
  let settings = initial;
  let quiet = false;
  const lastShownAt = new Map<string, number>();
  return {
    updateSettings(values) {
      settings = settingsFromValues(values);
    },
    setQuiet(value) {
      quiet = value;
    },
    notify(request) {
      if (quiet) {
        return false;
      }
      const current = now();
      if (
        !shouldNotify(settings, {
          background: request.background ?? false,
          taskComplete: request.taskComplete,
          now: current,
        })
      ) {
        return false;
      }
            const fingerprint = request.title + "\u0000" + request.body;
      const currentMs = current.getTime();
      for (const [key, ts] of lastShownAt) {
        if (currentMs - ts > DEDUP_WINDOW_MS) {
          lastShownAt.delete(key);
        }
      }
      const last = lastShownAt.get(fingerprint);
      if (last !== undefined && currentMs - last < DEDUP_WINDOW_MS) {
        return false;
      }
      lastShownAt.set(fingerprint, currentMs);
      factory({
        title: request.title,
        body: request.body,
        silent: !settings.sound,
      }).show();
      return true;
    },
  };
}
