/** M19 调度存档服务：宿主侧用数据库保存派活插件的调度表。 */
export const SCHEDULES_STORE_SERVICE = 'dispatch:schedules-store';

/**
 * 时区填这个值表示「按这台电脑现在的时区算」：每次算时间都现取本机时区，换了时区跟着换。
 * 新建、改时不填时区一律存这个值；老存档里写死的 IANA 时区名照旧认。
 */
export const SCHEDULE_LOCAL_TIMEZONE = 'local';

/**
 * 补做选项：电脑关着或睡着时错过了到点，醒来怎么办。
 * latest：醒来补做错过的最近一次；skip：不补，等下一次到点。
 * 只在这一处列，插件、存档、界面都引用它；界面文字见 SCHEDULE_CATCH_UP_LABELS。
 */
export const SCHEDULE_CATCH_UP_POLICIES = ['latest', 'skip'] as const;
export type ScheduleCatchUpPolicy = (typeof SCHEDULE_CATCH_UP_POLICIES)[number];

/** 补做选项的界面说法（编辑表单用），和 SCHEDULE_CATCH_UP_POLICIES 一一对应。 */
export const SCHEDULE_CATCH_UP_LABELS: Readonly<Record<ScheduleCatchUpPolicy, string>> = {
  latest: '错过了就在开机或醒来后补跑一次',
  skip: '错过了就不补，等下一次',
};

/** 与调度表 toJSON() 一一对应的存档记录；所有时间列都是 ISO 字符串。 */
export interface ScheduleRecord {
  readonly id: string;
  /** 任务名字，列表当标题用；老存档没有，按 null 处理，界面退回用「做什么」那句。 */
  readonly name?: string | null;
  readonly cron: string;
  /** IANA 时区名，或 SCHEDULE_LOCAL_TIMEZONE（按本机时区算）。 */
  readonly timezone: string;
  readonly text: string;
  readonly memberId: string;
  readonly sessionMode: string;
  readonly sessionId: string | null;
  /** 结果回送到的目标会话 id；老存档没有该字段，读取时按 null 处理。 */
  readonly resultSessionId?: string | null;
  readonly worktree: string | null;
  readonly catchUp: ScheduleCatchUpPolicy;
  readonly paused: boolean;
  readonly createdAt: string;
  readonly lastRun: string | null;
  readonly resumedAt: string | null;
  readonly anchorAt: string | null;
}

/**
 * 这一次是怎么跑起来的：到点（scheduled）、开机或醒来补跑（catch-up）、
 * 点「立即跑一次」（manual）、暂停后点「继续」当场跑的那次（resume）。
 */
export const SCHEDULE_RUN_TRIGGERS = ['scheduled', 'catch-up', 'manual', 'resume'] as const;
export type ScheduleRunTrigger = (typeof SCHEDULE_RUN_TRIGGERS)[number];

/** 一次运行的状态：已交给成员在跑、做完、没做成。 */
export const SCHEDULE_RUN_STATUSES = ['running', 'done', 'failed'] as const;
export type ScheduleRunStatus = (typeof SCHEDULE_RUN_STATUSES)[number];

/** 每条定时任务最多留这么多次运行记录，超出的从最早的删起。 */
export const SCHEDULE_RUN_HISTORY_LIMIT = 50;

/**
 * 一次运行的记录。按 taskId 认一次：同一个 taskId 只记一条，状态随后更新。
 * 打开这次结果：sessionId 是这次跑的那段对话，taskId 是任务中心里那件。
 */
export interface ScheduleRunRecord {
  /** 和 taskId 相同，一次一条。 */
  readonly id: string;
  readonly scheduleId: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly trigger: ScheduleRunTrigger;
  /** 这次对应的计划时刻（到点和补跑是计划时刻，手动和继续是点下去的时刻）。 */
  readonly plannedAt: string;
  /** 交给派活的时刻。 */
  readonly startedAt: string;
  readonly status: ScheduleRunStatus;
  /** 做完或没做成的时刻；还在跑是 null。 */
  readonly finishedAt: string | null;
  /** 成员交回的正文：去掉了交回格式（状态行、说法提醒、思考段）；没交回是 null。 */
  readonly result: string | null;
  /** 没做成的原因，用日常话写；做完或还在跑是 null。 */
  readonly error: string | null;
}

/**
 * 调度存档的宿主服务；upsert 是 put 的同义别名，方便插件按名字调用。
 * 运行记录那三个是后加的：老宿主没有时插件只在内存里记，重启就没了。
 */
export interface SchedulesStore {
  readonly list: () => readonly ScheduleRecord[];
  readonly put: (record: ScheduleRecord) => void;
  readonly upsert: (record: ScheduleRecord) => void;
  /** 删一条定时任务，连同它的运行记录。 */
  readonly remove: (id: string) => boolean;
  /** 全部运行记录，按开始时刻从早到晚。 */
  readonly listRuns?: () => readonly ScheduleRunRecord[];
  readonly putRun?: (run: ScheduleRunRecord) => void;
  /** 删掉某条任务里这些编号的运行记录（超出上限时删最早的用）。 */
  readonly removeRuns?: (scheduleId: string, runIds: readonly string[]) => void;
}

/**
 * 交回给用户看的定时任务结果只留正文：去掉成员按派活规矩写的交回格式。
 * 去掉的有：`<think>` 思考段、「状态：做完／没做完：原因」那一行（含加粗写法和括号里的提交号说明）、
 * 开头「说法提醒：…」那一段（那是只对用户本人说话时用的，不属于结果）。
 * 代码块里的内容原样保留。去完是空的回空串，调用方据此写「成员没写正文」。
 */
export function scheduledResultBody(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n') : '';
  const withoutThink = text.replace(/<think[^>]*>[\s\S]*?<\/think[^>]*>/gi, '');
  const lines = withoutThink.split('\n');
  const kept: string[] = [];
  let inFence = false;
  let skippingReminder = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      skippingReminder = false;
      kept.push(line);
      continue;
    }
    if (inFence) {
      kept.push(line);
      continue;
    }
    const bare = trimmed.replace(/^[>*_#\s-]+/, '').replace(/^\*\*/, '');
    if (/^说法提醒\s*[：:]/.test(bare)) {
      // 说法提醒占一整段：到下一个空行为止都不要。
      skippingReminder = true;
      continue;
    }
    if (skippingReminder) {
      if (trimmed === '') {
        skippingReminder = false;
      }
      continue;
    }
    if (/^状态\s*[：:]/.test(bare)) {
      continue;
    }
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
