import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  CLICK_SEND,
  CLICK_START_RESEARCH,
  DEEP_RESEARCH_ON,
  FOCUS_INPUT,
  INPUT_TEXT,
  PROBE,
  TOGGLE_DEEP_RESEARCH,
} from './gemini-page';
import { createGeminiWeb, type GeminiPage, type GeminiProbe } from './gemini-web';

const BLANK: GeminiProbe = {
  login: false,
  hasInput: true,
  generating: false,
  count: 0,
  text: '',
  links: [],
  controls: false,
  startResearch: false,
  error: '',
};

/** 假的 Gemini 页面：发送后按 afterSend 一步步给页面现状，最后一步一直停着。 */
function fakePage(opts: {
  before?: Partial<GeminiProbe>;
  afterSend?: Partial<GeminiProbe>[];
  afterStart?: Partial<GeminiProbe>[];
  toggle?: string[];
}) {
  const log: string[] = [];
  let typed = '';
  let sent = false;
  let startClicked = false;
  let step = 0;
  let toggles = [...(opts.toggle ?? [])];
  let shown = 0;
  const page: GeminiPage = {
    open: (fresh) => {
      log.push(`open:${fresh}`);
      typed = '';
      sent = false;
      startClicked = false;
      step = 0;
      return Promise.resolve();
    },
    show: () => {
      shown += 1;
    },
    insertText: (text) => {
      typed += text;
      return Promise.resolve();
    },
    pressEnter: () => {
      sent = true;
      return Promise.resolve();
    },
    run: <T>(script: string): Promise<T> => {
      const answer = (value: unknown) => Promise.resolve(value as T);
      if (script === PROBE) {
        if (!sent) return answer({ ...BLANK, ...opts.before });
        const seq = startClicked ? (opts.afterStart ?? []) : (opts.afterSend ?? []);
        const state = seq[Math.min(step, seq.length - 1)] ?? {};
        step += 1;
        return answer({ ...BLANK, ...opts.before, ...state });
      }
      if (script === FOCUS_INPUT) return answer(true);
      if (script === INPUT_TEXT) return answer(typed);
      if (script === CLICK_SEND) {
        log.push('send');
        sent = true;
        return answer(true);
      }
      if (script === CLICK_START_RESEARCH) {
        log.push('start-research');
        startClicked = true;
        step = 0;
        return answer(true);
      }
      if (script === TOGGLE_DEEP_RESEARCH) {
        const next = toggles.shift() ?? 'missing';
        log.push(`toggle:${next}`);
        return answer(next);
      }
      if (script === DEEP_RESEARCH_ON) return answer(true);
      throw new Error('没见过的脚本');
    },
  };
  return {
    page,
    log,
    shown: () => shown,
    reset: (next: string[]) => {
      toggles = next;
    },
  };
}

function clock() {
  let t = 1_000_000;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
  };
}

describe('Gemini 网页版', () => {
  it('送进页面的脚本都是能解析的 JS', () => {
    for (const source of [
      PROBE,
      FOCUS_INPUT,
      INPUT_TEXT,
      CLICK_SEND,
      CLICK_START_RESEARCH,
      TOGGLE_DEEP_RESEARCH,
      DEEP_RESEARCH_ON,
    ]) {
      expect(() => new Script(source)).not.toThrow();
    }
  });

  it('填提示词、发送、等文字不再变，取回回答和链接', async () => {
    const fake = fakePage({
      afterSend: [
        { generating: true, count: 1, text: '第一' },
        { generating: true, count: 1, text: '第一段' },
        {
          count: 1,
          text: '第一段写完',
          controls: true,
          links: [{ title: '出处', url: 'https://example.com' }],
        },
      ],
    });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('帮我查一下');
    expect(job.status).toBe('queued');
    await web.idle();
    const done = web.result(job.id);
    expect(done?.status).toBe('done');
    expect(done?.answer).toBe('第一段写完');
    expect(done?.links).toEqual([{ title: '出处', url: 'https://example.com' }]);
    expect(fake.log).toEqual(['open:true', 'send']);
    expect(fake.shown()).toBe(0);
  });

  it('没登录就停下、把窗口摆出来，不发', async () => {
    const fake = fakePage({ before: { login: true, hasInput: false } });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('问题');
    await web.idle();
    const failed = web.result(job.id);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('登录');
    expect(fake.log).not.toContain('send');
    expect(fake.shown()).toBe(1);
  });

  it('页面报错（限流这类）就停，不重试', async () => {
    const fake = fakePage({
      afterSend: [{ count: 1, text: '', error: "You've reached your limit" }],
    });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('问题');
    await web.idle();
    expect(web.result(job.id)?.error).toContain('reached your limit');
    expect(fake.log.filter((l) => l === 'send')).toHaveLength(1);
  });

  it('深度研究：先开开关，计划出来点「开始研究」，报告写完再取', async () => {
    const fake = fakePage({
      toggle: ['menu', 'clicked'],
      afterSend: [
        { generating: true, count: 1, text: '研究计划' },
        { count: 1, text: '研究计划写好了', startResearch: true },
      ],
      afterStart: [
        { generating: true, count: 1, text: '报告' },
        { count: 1, text: '整篇报告', controls: true },
      ],
    });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('深度研究这个', true);
    await web.idle();
    const done = web.result(job.id);
    expect(done?.status).toBe('done');
    expect(done?.answer).toBe('整篇报告');
    expect(fake.log).toEqual([
      'open:true',
      'toggle:menu',
      'toggle:clicked',
      'send',
      'start-research',
    ]);
  });

  it('找不到深度研究开关就停，不发', async () => {
    const fake = fakePage({ toggle: ['missing'] });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('深度研究这个', true);
    await web.idle();
    expect(web.result(job.id)?.error).toContain('深度研究');
    expect(fake.log).not.toContain('send');
  });

  it('一次只跑一件，两件之间留间隔', async () => {
    const c = clock();
    const finished: number[] = [];
    const fake = fakePage({ afterSend: [{ count: 1, text: '好', controls: true }] });
    const open = fake.page.open.bind(fake.page);
    fake.page.open = async (fresh) => {
      finished.push(c.now());
      await open(fresh);
    };
    const web = createGeminiWeb({ page: fake.page, ...c, gapMs: 30_000 });
    const a = web.ask('一');
    const b = web.ask('二');
    expect(web.result(b.id)?.status).toBe('queued');
    await web.idle();
    expect(web.result(a.id)?.status).toBe('done');
    expect(web.result(b.id)?.status).toBe('done');
    const [first, second] = finished;
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(30_000);
  });

  it('发出去一直没动静就停', async () => {
    const fake = fakePage({ afterSend: [{}] });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const job = web.ask('问题');
    await web.idle();
    expect(web.result(job.id)?.error).toContain('没有反应');
  });

  it('管道命令：ask 给编号，result 取结果，不认的编号说清楚', async () => {
    const fake = fakePage({ afterSend: [{ count: 1, text: '答', controls: true }] });
    const web = createGeminiWeb({ page: fake.page, ...clock() });
    const asked = (await web.handle({ type: 'gemini', op: 'ask', prompt: '问' })) as { id: string };
    await web.idle();
    expect(await web.handle({ type: 'gemini', op: 'result', id: asked.id })).toMatchObject({
      status: 'done',
      answer: '答',
    });
    expect(await web.handle({ type: 'gemini', op: 'result', id: 'nope' })).toHaveProperty('error');
  });
});
