import { useEffect, useId, useState } from 'react';
import { messageOf } from '@host';

/** 外壳回的一题进度：只给人看的几项，没有提示词和回答正文。 */
interface GeminiJobLine {
  readonly status: 'queued' | 'running' | 'done' | 'failed';
  readonly deepResearch: boolean;
  readonly step?: string;
  readonly error?: string;
}

const STATUS_TEXT: Record<GeminiJobLine['status'], string> = {
  queued: '排着队',
  running: '在写',
  done: '写完了',
  failed: '没成',
};

/** 隔多久看一次最近那题的进度。 */
const REFRESH_MS = 10_000;

function lineOf(job: GeminiJobLine | null): string {
  if (job === null)
    return '要做深度研究报告时，主会话会把题交给你自己订阅的 Gemini 网页版；第一次先点「打开窗口」登录谷歌账号';
  const kind = job.deepResearch ? '深度研究' : '提问';
  if (job.status === 'failed') return `最近一次${kind}没成：${job.error ?? '原因没报上来'}`;
  const step = job.status === 'running' && job.step !== undefined ? `（${job.step}）` : '';
  return `最近一次${kind}：${STATUS_TEXT[job.status]}${step}`;
}

function lastJob(raw: unknown): GeminiJobLine | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const jobs = (raw as { jobs?: unknown }).jobs;
  if (!Array.isArray(jobs) || jobs.length === 0) return null;
  const last: unknown = jobs[jobs.length - 1];
  return typeof last === 'object' && last !== null ? (last as GeminiJobLine) : null;
}

/**
 * 成员那一页的「Gemini 网页版」：用用户自己的 Gemini 订阅答题（能开深度研究）。
 * 用户在这里打开风的 Gemini 窗口自己登录；题由主会话交，这里只看最近一题的进度。
 */
export function GeminiWeb({ highlighted }: { readonly highlighted: boolean }) {
  const [job, setJob] = useState<GeminiJobLine | null>(null);
  const [problem, setProblem] = useState('');
  const [opening, setOpening] = useState(false);
  const labelId = useId();

  useEffect(() => {
    let alive = true;
    const load = (): void => {
      window.fengApp
        .geminiCommand('list')
        .then((raw) => {
          if (alive) setJob(lastJob(raw));
        })
        .catch((error: unknown) => {
          if (alive) setProblem(`进度没读到：${messageOf(error)}`);
        });
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  function open(): void {
    setProblem('');
    setOpening(true);
    window.fengApp
      .geminiCommand('open')
      .catch((error: unknown) => {
        setProblem(`没打开：${messageOf(error)}`);
      })
      .finally(() => setOpening(false));
  }

  return (
    <div
      className={'settings-group-row settings-field' + (highlighted ? ' is-flash' : '')}
      data-settings-key="members.gemini"
      data-testid="settings-gemini-web"
    >
      <div className="settings-field-text">
        <span className="settings-field-label" id={labelId}>
          Gemini 网页版
        </span>
        <p className="settings-field-description" role="status">
          {lineOf(job)}
        </p>
        {problem === '' ? null : (
          <p className="settings-field-error" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="settings-field-control">
        <button
          type="button"
          className="btn"
          aria-describedby={labelId}
          disabled={opening}
          onClick={open}
        >
          {opening ? '正在打开…' : '打开窗口'}
        </button>
      </div>
    </div>
  );
}
