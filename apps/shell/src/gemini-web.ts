import type { TaskMcpGeminiCommand } from '@feng/contracts';
import {
  CLICK_SEND,
  CLICK_START_RESEARCH,
  DEEP_RESEARCH_ON,
  FOCUS_INPUT,
  INPUT_TEXT,
  PROBE,
  TOGGLE_DEEP_RESEARCH,
} from './gemini-page';

/**
 * 用用户自己订阅的 Gemini 网页版答题（方案：记忆仓库 项目/风/方案/安全/Gemini网页版怎么接.md）：
 * 在风自己的 Gemini 窗口里像人一样填提示词、点发送、等写完再把回答取回来；不调 API，不碰 cookie 和令牌。
 * 一次只跑一件，两件之间留间隔；要登录、找不到输入框、页面报错（含限流）就停下说原因，不重试。
 * 窗口怎么开、脚本怎么送进页面由 page 给，这里只管步骤和判断，单测拿假页面测。
 */

export interface GeminiPage {
  /** 窗口没开就开；fresh 时回到新对话页（每题一个新对话，前后题不串）。 */
  open(fresh: boolean): Promise<void>;
  /** 把窗口摆到用户面前（要登录、出错时）。 */
  show(): void;
  run<T>(script: string): Promise<T>;
  /** 往有焦点的输入框里打字，和人用输入法输入一样走浏览器自己的输入通道。 */
  insertText(text: string): Promise<void>;
  pressEnter(): Promise<void>;
}

export interface GeminiProbe {
  readonly login: boolean;
  readonly hasInput: boolean;
  readonly generating: boolean;
  readonly count: number;
  readonly text: string;
  readonly links: readonly { readonly title: string; readonly url: string }[];
  readonly controls: boolean;
  readonly startResearch: boolean;
  readonly error: string;
}

export type GeminiJobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface GeminiJobView {
  readonly id: string;
  readonly status: GeminiJobStatus;
  readonly deepResearch: boolean;
  readonly queuedAt: number;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  /** 正在哪一步，给人看。 */
  readonly step?: string;
  readonly answer?: string;
  readonly links?: readonly { readonly title: string; readonly url: string }[];
  readonly error?: string;
}

export interface GeminiWebOptions {
  readonly page: GeminiPage;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** 两题之间至少隔多久。 */
  readonly gapMs?: number;
  /** 看一次页面隔多久。 */
  readonly pollMs?: number;
  /** 普通回答、深度研究各最多等多久。 */
  readonly answerTimeoutMs?: number;
  readonly researchTimeoutMs?: number;
  /** 记住最近几题的结果。 */
  readonly keep?: number;
}

const DEFAULTS = {
  gapMs: 20_000,
  pollMs: 2_000,
  answerTimeoutMs: 10 * 60_000,
  researchTimeoutMs: 60 * 60_000,
  keep: 20,
};

/** 发出去后多久没动静算没发出去。 */
const SEND_TIMEOUT_MS = 60_000;
/** 等输入框出来最多多久（页面刚打开时还在加载）。 */
const INPUT_WAIT_MS = 20_000;
/** 回答文字多久不变才算写完：有「复制、赞、踩」这类收尾按钮时短，没有时长。 */
const STABLE_WITH_CONTROLS_MS = 4_000;
const STABLE_WITHOUT_CONTROLS_MS = 20_000;
/** 深度研究的报告写得慢，中途会停顿，多等一会儿。 */
const STABLE_RESEARCH_MS = 45_000;
/** 深度研究计划写完后，多久还没出现「开始研究」就算页面变了。 */
const START_BUTTON_WAIT_MS = 3 * 60_000;

class StopError extends Error {}

function compact(text: string): string {
  return text.replace(/\s+/g, '');
}

export function createGeminiWeb(options: GeminiWebOptions) {
  const page = options.page;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gapMs = options.gapMs ?? DEFAULTS.gapMs;
  const pollMs = options.pollMs ?? DEFAULTS.pollMs;
  const answerTimeoutMs = options.answerTimeoutMs ?? DEFAULTS.answerTimeoutMs;
  const researchTimeoutMs = options.researchTimeoutMs ?? DEFAULTS.researchTimeoutMs;
  const keep = options.keep ?? DEFAULTS.keep;

  const jobs = new Map<string, GeminiJobView>();
  let queue: Promise<void> = Promise.resolve();
  let lastFinishedAt = 0;
  let seq = 0;

  function update(id: string, patch: Partial<GeminiJobView>): void {
    const job = jobs.get(id);
    if (job !== undefined) jobs.set(id, { ...job, ...patch });
  }

  function forgetOld(): void {
    const finished = [...jobs.values()].filter((j) => j.status === 'done' || j.status === 'failed');
    for (const job of finished.slice(0, Math.max(0, finished.length - keep))) jobs.delete(job.id);
  }

  const probe = () => page.run<GeminiProbe>(PROBE);

  async function waitInput(): Promise<GeminiProbe> {
    const deadline = now() + INPUT_WAIT_MS;
    for (;;) {
      const state = await probe();
      if (state.login) {
        page.show();
        throw new StopError('要先登录：Gemini 窗口已经打开，请在里面登录你的谷歌账号，登好再交');
      }
      if (state.hasInput) return state;
      if (now() >= deadline) {
        page.show();
        throw new StopError('找不到 Gemini 的输入框：页面可能改版了，窗口已经打开，可以看一眼');
      }
      await sleep(1_000);
    }
  }

  async function turnOnDeepResearch(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await page.run<string>(TOGGLE_DEEP_RESEARCH);
      if (result === 'on') return;
      if (result === 'missing') break;
      await sleep(1_000);
      if (result === 'clicked' && (await page.run<boolean>(DEEP_RESEARCH_ON))) return;
    }
    page.show();
    throw new StopError('页面上找不到「深度研究」开关：可能是这个账号没有，或者页面改版了');
  }

  async function runJob(id: string, prompt: string, deepResearch: boolean): Promise<void> {
    const wait = lastFinishedAt + gapMs - now();
    if (wait > 0) await sleep(wait);
    update(id, { status: 'running', startedAt: now(), step: '打开新对话' });
    await page.open(true);
    const before = await waitInput();
    if (deepResearch) {
      update(id, { step: '打开深度研究' });
      await turnOnDeepResearch();
    }
    update(id, { step: '填提示词' });
    if (!(await page.run<boolean>(FOCUS_INPUT))) {
      page.show();
      throw new StopError('点不进 Gemini 的输入框：页面可能改版了');
    }
    await page.insertText(prompt);
    const typed = compact(await page.run<string>(INPUT_TEXT));
    if (!typed.includes(compact(prompt).slice(0, 40))) {
      page.show();
      throw new StopError('提示词没填进输入框：页面可能改版了，这次没有发出去');
    }
    await sleep(500);
    if (!(await page.run<boolean>(CLICK_SEND))) await page.pressEnter();
    update(id, { step: '等回答' });

    const sentAt = now();
    const deadline = sentAt + (deepResearch ? researchTimeoutMs : answerTimeoutMs);
    let started = false;
    let planDoneAt = 0;
    let lastText = '';
    let changedAt = now();
    let seenReply = false;
    for (;;) {
      await sleep(pollMs);
      const state = await probe();
      if (state.login) {
        page.show();
        throw new StopError('登录过期了：请在 Gemini 窗口里重新登录，再交一次');
      }
      if (state.error !== '') {
        page.show();
        throw new StopError(`Gemini 页面报错：${state.error}`);
      }
      if (!seenReply) {
        seenReply = state.count > before.count || state.generating;
        if (!seenReply) {
          if (now() - sentAt > SEND_TIMEOUT_MS) {
            page.show();
            throw new StopError('发出去后页面一直没有反应：可能没发出去，窗口已经打开，可以看一眼');
          }
          continue;
        }
      }
      if (deepResearch && !started && state.startResearch) {
        await page.run<boolean>(CLICK_START_RESEARCH);
        started = true;
        changedAt = now();
        update(id, { step: '深度研究中' });
        continue;
      }
      if (state.text !== lastText) {
        lastText = state.text;
        changedAt = now();
      }
      const quiet = now() - changedAt;
      if (deepResearch && !started) {
        // 计划写完、还没出现「开始研究」：等一会儿，再没有就当页面变了。
        if (!state.generating && state.text !== '') {
          if (planDoneAt === 0) planDoneAt = now();
          if (now() - planDoneAt > START_BUTTON_WAIT_MS) {
            page.show();
            throw new StopError('深度研究的计划出来了，但找不到「开始研究」按钮：页面可能改版了');
          }
        }
      } else if (!state.generating && state.text !== '') {
        const need = deepResearch
          ? STABLE_RESEARCH_MS
          : state.controls
            ? STABLE_WITH_CONTROLS_MS
            : STABLE_WITHOUT_CONTROLS_MS;
        if (quiet >= need) {
          update(id, {
            status: 'done',
            finishedAt: now(),
            step: '写完了',
            answer: state.text,
            links: state.links,
          });
          return;
        }
      }
      if (now() >= deadline) {
        page.show();
        throw new StopError(
          deepResearch
            ? '深度研究一个小时还没写完：窗口已经打开，可以看一眼进度'
            : '十分钟还没写完：窗口已经打开，可以看一眼',
        );
      }
    }
  }

  function enqueue(id: string, prompt: string, deepResearch: boolean): void {
    queue = queue.then(async () => {
      try {
        await runJob(id, prompt, deepResearch);
      } catch (error) {
        const reason =
          error instanceof StopError
            ? error.message
            : `Gemini 窗口出错：${error instanceof Error ? error.message : String(error)}`;
        update(id, { status: 'failed', finishedAt: now(), error: reason });
      } finally {
        lastFinishedAt = now();
        forgetOld();
      }
    });
  }

  /** 提示词只交给队列，不留在记录里：结果和进度给人看时不带它。 */
  function ask(prompt: string, deepResearch = false): GeminiJobView {
    seq += 1;
    const id = `gemini-${now().toString(36)}-${seq}`;
    const job: GeminiJobView = { id, status: 'queued', deepResearch, queuedAt: now() };
    jobs.set(id, job);
    enqueue(id, prompt, deepResearch);
    return job;
  }

  function result(id: string): GeminiJobView | null {
    return jobs.get(id) ?? null;
  }

  return {
    ask,
    result,
    list: (): GeminiJobView[] => [...jobs.values()],
    /** 管道来的命令：ask 给编号，result 给结果。 */
    handle: (command: TaskMcpGeminiCommand): Promise<unknown> => {
      if (command.op === 'ask') {
        const job = ask(command.prompt, command.deepResearch === true);
        return Promise.resolve({
          id: job.id,
          status: job.status,
          hint: '过几分钟用 gemini_result 按编号取',
        });
      }
      return Promise.resolve(
        result(command.id) ?? { error: '没有这个编号，或者结果太旧已经清掉了' },
      );
    },
    /** 等队列里的都跑完（测试用）。 */
    idle(): Promise<void> {
      return queue;
    },
  };
}

export type GeminiWeb = ReturnType<typeof createGeminiWeb>;
