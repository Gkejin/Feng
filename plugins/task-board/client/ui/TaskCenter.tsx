import { useState } from 'react';
import {
  clock,
  controlledFileCommand,
  Dialog,
  exportTaskHandoff,
  memberDisplayName,
  messageOf,
  useHost,
  useMemberLook,
  useService,
  WORKSPACE,
} from '@host';
import {
  useTaskBoard,
  type CenterData,
  type CenterEventItem,
  type CenterTaskItem,
} from './session';

/** 做完的（作废的、通过且改动并回去了的）收进一行，展开才看；还在走的、改动没并回去的全摊开。 */
function isFinished(task: CenterTaskItem): boolean {
  if (task.status === 'cancelled') return true;
  return (
    task.status === 'accepted' && task.mergeStatus !== 'pending' && task.mergeStatus !== 'blocked'
  );
}
/** 详情里每件只看最近几条动静，全部记录在存档里。 */
const RECENT_EVENTS = 5;

/** 还剩多久没更新就标「无响应」：放进悬停提示，不挤在主信息里（Antigravity 审稿：倒计时放正文让人焦虑）。 */
function leaseText(ms: number): string {
  if (ms < 60_000) return '不到 1 分钟没有更新就会标成「无响应」';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} 分钟内没有更新就会标成「无响应」`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} 小时内没有更新就会标成「无响应」`;
}

/** 做了多久：按这一段开始的时刻算，给人看大概，不精确到秒。 */
function elapsedText(since: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - since) / 60_000));
  if (minutes < 1) return '刚开始';
  if (minutes < 60) return `已用 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `已用 ${hours} 小时` : `已用 ${hours} 小时 ${rest} 分钟`;
}

/** 谁在做：主会话自己动手的写明「亲自做」，和成员经派活领的分得开。 */
function doerText(task: CenterTaskItem, memberName: (id: string) => string): string {
  const name = memberName(task.claimMemberId || task.lastMemberId);
  return task.claimBySelf ? `${name}（亲自做）` : name;
}

/** 顶上的分组条：一眼看出各有几件，点一下只看那一组（看全部时保留上下级缩进）。 */
const FILTERS = [
  { key: 'all', label: '全部', match: () => true },
  { key: 'doing', label: '进行中', match: (t: CenterTaskItem) => t.status === 'claimed' },
  { key: 'review', label: '待验收', match: (t: CenterTaskItem) => t.status === 'submitted' },
  {
    key: 'problem',
    label: '有问题',
    match: (t: CenterTaskItem) =>
      t.status === 'stuck' ||
      t.status === 'replan' ||
      t.status === 'lost' ||
      t.mergeStatus === 'blocked',
  },
  { key: 'waiting', label: '待接手', match: (t: CenterTaskItem) => t.status === 'open' },
] as const;
type FilterKey = (typeof FILTERS)[number]['key'];

/** 按上级分组：上级编号 → 它的下级。上级不在这份里的当顶层。 */
function childrenMap(tasks: readonly CenterTaskItem[]): Map<string, CenterTaskItem[]> {
  const byParent = new Map<string, CenterTaskItem[]>();
  const ids = new Set(tasks.map((task) => task.id));
  for (const task of tasks) {
    const key = ids.has(task.parentId) ? task.parentId : '';
    byParent.set(key, [...(byParent.get(key) ?? []), task]);
  }
  return byParent;
}

/** 一件活交了就把程序核过的交付摊开：改动、新产物、位置和提交时的差异。 */
const TASK_DELIVERY_FILE_SOURCE = '任务交付';

type DeliveryFileAction = 'open' | 'reveal';

function Delivery({
  task,
  memberName,
}: {
  readonly task: CenterTaskItem;
  readonly memberName: (id: string) => string;
}) {
  const [copied, setCopied] = useState('');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [comparing, setComparing] = useState(false);
  const hasSubmission =
    task.submissionSummary !== '' || task.changedFiles.length > 0 || task.artifacts.length > 0;
  if (!hasSubmission) return null;
  const locationOf = (file: string): string => {
    const artifactPath = task.artifacts.find((item) => item.path === file)?.absolutePath ?? '';
    if (artifactPath !== '') return artifactPath;
    const root = task.workspacePath !== '' ? task.workspacePath : task.repoPath;
    return root === '' ? file : `${root}/${file}`;
  };
  async function copy(file: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(locationOf(file));
      setCopied(file);
    } catch {
      setCopied('');
    }
  }
  async function act(file: string, action: DeliveryFileAction): Promise<void> {
    setErrors((current) => ({ ...current, [file]: '' }));
    try {
      const result = await controlledFileCommand(
        TASK_DELIVERY_FILE_SOURCE,
        `${task.id}:${file}`,
        action,
      );
      setErrors((current) => ({
        ...current,
        [file]: result.ok ? '' : (result.reason ?? '原因不明'),
      }));
    } catch {
      setErrors((current) => ({ ...current, [file]: '操作没做成，请确认文件还在' }));
    }
  }
  const fileButtons = (file: string) => (
    <>
      <button type="button" className="link-btn" onClick={() => void act(file, 'open')}>
        打开
      </button>
      <button type="button" className="link-btn" onClick={() => void act(file, 'reveal')}>
        在文件夹里显示
      </button>
      {errors[file] !== undefined && errors[file] !== '' && (
        <span className="center-files" role="status">
          没做成：{errors[file]}
        </span>
      )}
    </>
  );
  return (
    <section className="center-delivery" aria-label="本次交付">
      <h4>本次交付</h4>
      {task.submissionSummary !== '' && <p className="center-summary">{task.submissionSummary}</p>}
      {task.drafts.length > 0 && (
        <>
          <div className="center-drafts-head">
            <h5>整合前几家的原稿</h5>
            <button type="button" className="link-btn" onClick={() => setComparing(true)}>
              并排看
            </button>
          </div>
          <div className="center-drafts">
            {task.drafts.map((draft) => (
              <section
                key={draft.memberId}
                className="center-draft"
                aria-label={`${memberName(draft.memberId)}的原稿`}
              >
                <h6>
                  {memberName(draft.memberId)}
                  {draft.ok ? '' : ' · 没出成'}
                </h6>
                <p>{draft.text}</p>
              </section>
            ))}
          </div>
          {/* 右栏太窄，几份只能摞着；并排比要宽弹窗：整合后的放第一栏，几家原稿跟在后面，一起滚。 */}
          <Dialog.Root open={comparing} onOpenChange={setComparing}>
            <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay" />
              <Dialog.Content
                className="dialog dialog-wide center-compare"
                aria-describedby={undefined}
              >
                <Dialog.Title className="dialog-title">{task.title} · 并排看原稿</Dialog.Title>
                <div className="center-compare-columns">
                  {task.submissionSummary !== '' && (
                    <section className="center-compare-column" aria-label="整合后">
                      <h6>整合后</h6>
                      <p>{task.submissionSummary}</p>
                    </section>
                  )}
                  {task.drafts.map((draft) => (
                    <section
                      key={draft.memberId}
                      className="center-compare-column"
                      aria-label={`${memberName(draft.memberId)}出的方案`}
                    >
                      <h6>
                        {memberName(draft.memberId)}
                        {draft.ok ? '' : ' · 没出成'}
                      </h6>
                      <p>{draft.text}</p>
                    </section>
                  ))}
                </div>
                <div className="dialog-actions">
                  <button type="button" className="btn" onClick={() => setComparing(false)}>
                    关闭
                  </button>
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      )}
      {task.changedFiles.length > 0 && (
        <>
          <h5>改了哪些文件</h5>
          <ul className="center-delivery-files">
            {task.changedFiles.map((file) => {
              const diff = task.diffs[file];
              return (
                <li key={file}>
                  <code>{file}</code>
                  <span className="center-files">位置：{locationOf(file)}</span>
                  <button type="button" className="link-btn" onClick={() => void copy(file)}>
                    {copied === file ? '已复制位置' : '复制位置'}
                  </button>
                  {fileButtons(file)}
                  {diff !== undefined && (
                    <details className="center-diff">
                      <summary>看差异</summary>
                      <pre>{diff}</pre>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <h5>新生成的产物</h5>
      {task.artifacts.length === 0 ? (
        <p>没有新产物。</p>
      ) : (
        <ul className="center-delivery-files">
          {task.artifacts.map((item) => (
            <li key={item.path}>
              <code>{item.path}</code>
              <span className="center-files">
                {item.description} · {item.type}
              </span>
              <span className="center-files">位置：{item.absolutePath}</span>
              <button type="button" className="link-btn" onClick={() => void copy(item.path)}>
                {copied === item.path ? '已复制位置' : '复制位置'}
              </button>
              {fileButtons(item.path)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 单件交接包：任务卡、对话、交付清单、相关记忆和产物副本放进你选的文件夹，导完打开它。 */
function HandoffExport({ taskId }: { readonly taskId: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function run(): Promise<void> {
    setBusy(true);
    setNote('');
    try {
      const result = await exportTaskHandoff(taskId);
      if (result.ok) {
        const missing =
          result.missing.length > 0
            ? `；${result.missing.length} 个没拷成，原因写在交付清单里`
            : '';
        setNote(`已导出到 ${result.folder}，拷了 ${result.copied} 个文件${missing}`);
      } else if (result.canceled !== true) {
        setNote(`没导出：${result.reason}`);
      }
    } catch (error: unknown) {
      setNote(`没导出：${messageOf(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <p className="center-handoff">
      <button type="button" className="link-btn" disabled={busy} onClick={() => void run()}>
        {busy ? '正在导出…' : '导出这件的交接包'}
      </button>
      {note !== '' && (
        <span className="center-files" role="status">
          {note}
        </span>
      )}
    </p>
  );
}

function Detail({
  task,
  events,
  memberName,
}: {
  readonly task: CenterTaskItem;
  readonly events: readonly CenterEventItem[];
  readonly memberName: (id: string) => string;
}) {
  const recent = events.filter((event) => event.taskId === task.id).slice(-RECENT_EVENTS);
  return (
    <div className="center-detail">
      <dl>
        {task.goal !== '' && (
          <>
            <dt>要做成</dt>
            <dd>{task.goal}</dd>
          </>
        )}
        <dt>改哪些</dt>
        <dd>{task.readOnly ? '只读，不改文件' : task.writeScope.join('、') || '没写'}</dd>
        {task.steps.length > 0 && (
          <>
            <dt>步骤</dt>
            <dd>
              <ol>
                {task.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
            </dd>
          </>
        )}
        {task.verify !== '' && (
          <>
            <dt>怎么验</dt>
            <dd>{task.verify}</dd>
          </>
        )}
        {task.version > 1 && (
          <>
            <dt>第 {task.version} 版</dt>
            <dd>{task.versionNote}</dd>
          </>
        )}
        {/* 交的摘要只在下面「本次交付」里写一遍，这里不重复。 */}
        {task.reviewVerdict === 'rejected' && (
          <>
            <dt>没过</dt>
            <dd>{task.reviewNote}</dd>
          </>
        )}
        {task.stuckReason !== '' && task.status === 'stuck' && (
          <>
            <dt>卡在</dt>
            <dd>{task.stuckReason}</dd>
          </>
        )}
        {task.cancelReason !== '' && task.status === 'cancelled' && (
          <>
            <dt>作废</dt>
            <dd>{task.cancelReason}</dd>
          </>
        )}
        {task.mergeStatus === 'blocked' && (
          <>
            <dt>没并回去</dt>
            <dd>
              {task.mergeError || '未说明具体原因，请重试或点「问风怎么处理」'}
              ：到工作副本里解决后，让主会话再验收一次
            </dd>
          </>
        )}
      </dl>
      <Delivery task={task} memberName={memberName} />
      <HandoffExport taskId={task.id} />
      {recent.length > 0 && (
        <ol className="center-events" aria-label="最近的动静">
          {recent.map((event, index) => (
            <li key={`${event.at}-${index}`}>
              <time>{clock(event.at)}</time> {event.text}
            </li>
          ))}
        </ol>
      )}
      {task.progressText !== '' && (
        <p className="center-progress">
          当前进度：{task.progressText}
          <time>（更新于 {clock(task.progressAt)}）</time>
        </p>
      )}
      {task.claimMemberId !== '' && (
        <p
          className="center-claim"
          title={task.leaseLeftMs === null ? undefined : leaseText(task.leaseLeftMs)}
        >
          负责人：{doerText(task, memberName)}
          {task.claimedAt > 0 && ` · ${elapsedText(task.claimedAt, Date.now())}`}
        </p>
      )}
    </div>
  );
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function ReportPanel({ reports }: { readonly reports: CenterData['reports'] }) {
  return (
    <details className="center-reports">
      <summary>统计与交接</summary>
      {reports.stats.byMember.map((row) => (
        <p key={row.name}>
          {row.name}：{row.tasks} 件，通过 {row.accepted} 件，执行 {row.duration}，
          {row.tokenReported ? `${row.input} token` : 'token 未上报'}，
          {row.costReported ? `${row.cost} ${row.currency}`.trim() : '花费未上报'}
        </p>
      ))}
      <div className="center-report-actions">
        <button
          type="button"
          className="link-btn"
          onClick={() => download('风-任务交接包.md', reports.handoff)}
        >
          导出全部任务的交接包
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => download('风-完工改动清单.md', reports.changes)}
        >
          导出改动清单
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => download(reports.diary.filename, reports.diary.text)}
        >
          导出今日日记
        </button>
      </div>
    </details>
  );
}

/**
 * 任务中心：你和各个 AI 在同一处看所有任务——排队、谁在做、做到哪、改哪些文件。
 * 改任务只有调度能做；这里只能暂停领活、接着领活。
 */
export function TaskCenter() {
  const host = useHost();
  const { center } = useTaskBoard();
  const lookOf = useMemberLook(useService(WORKSPACE));
  const [openId, setOpenId] = useState('');
  const [showFinished, setShowFinished] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [toggling, setToggling] = useState(false);
  const [toggleProblem, setToggleProblem] = useState('');
  if (center.tasks.length === 0) return null;

  const memberName = (memberId: string): string =>
    memberDisplayName(lookOf(memberId).label, memberId);
  const active = center.tasks.filter((task) => !isFinished(task));
  const finished = center.tasks.filter(isFinished);
  const tree = childrenMap(showFinished ? center.tasks : active);

  function meta(task: CenterTaskItem): string {
    if (task.status === 'claimed') {
      const parts = [doerText(task, memberName)];
      if (task.claimedAt > 0) parts.push(elapsedText(task.claimedAt, Date.now()));
      if (task.progressText !== '') parts.push(task.progressText);
      return parts.join(' · ');
    }
    if (task.status === 'submitted') return `${memberName(task.lastMemberId)}已提交，等主会话验收`;
    if (task.status === 'open') return task.blocked;
    if (task.status === 'stuck') return task.stuckReason;
    if (task.status === 'replan' || task.status === 'lost') {
      return task.lastMemberId === '' ? '' : `上一位：${memberName(task.lastMemberId)}`;
    }
    if (task.mergeStatus === 'pending') return '正在把改动并回去';
    if (task.mergeStatus === 'blocked') return '改动没并回去';
    return '';
  }

  /** 一层一个列表，下级套在上级那一项里：缩进靠嵌套，读屏也认得出上下级。 */
  function nodes(parentId: string) {
    const items = tree.get(parentId) ?? [];
    if (items.length === 0) return null;
    return (
      <ul className={parentId === '' ? 'board-list center-tree' : 'center-tree is-nested'}>
        {items.map((task) => {
          const open = openId === task.id;
          const detail = meta(task);
          return (
            <li key={task.id}>
              <button
                type="button"
                className="board-item center-row"
                aria-expanded={open}
                onClick={() => setOpenId(open ? '' : task.id)}
              >
                <span className="board-item-title">
                  <span className={`center-status is-${task.status}`}>{task.statusLabel}</span>
                  {task.title}
                </span>
                {detail !== '' && <span className="board-item-meta">{detail}</span>}
              </button>
              {open && <Detail task={task} events={center.events} memberName={memberName} />}
              {nodes(task.id)}
            </li>
          );
        })}
      </ul>
    );
  }

  /** 只看某一组时平铺，不套上下级：上级可能不在这一组里。 */
  function flat(match: ((task: CenterTaskItem) => boolean) | undefined) {
    const items = match === undefined ? [] : active.filter(match);
    if (items.length === 0) return <p className="center-empty">这一组现在没有任务</p>;
    return (
      <ul className="board-list center-tree">
        {items.map((task) => {
          const open = openId === task.id;
          const detail = meta(task);
          return (
            <li key={task.id}>
              <button
                type="button"
                className="board-item center-row"
                aria-expanded={open}
                onClick={() => setOpenId(open ? '' : task.id)}
              >
                <span className="board-item-title">
                  <span className={`center-status is-${task.status}`}>{task.statusLabel}</span>
                  {task.title}
                </span>
                {detail !== '' && <span className="board-item-meta">{detail}</span>}
              </button>
              {open && <Detail task={task} events={center.events} memberName={memberName} />}
            </li>
          );
        })}
      </ul>
    );
  }

  function toggle(paused: boolean): void {
    setToggling(true);
    setToggleProblem('');
    host.backend
      .command({ op: 'center', action: paused ? 'resume' : 'pause' })
      .catch((error: unknown) => setToggleProblem(`没改成：${messageOf(error)}`))
      .finally(() => setToggling(false));
  }

  return (
    <section className="board-group center" aria-label="任务中心">
      <h3 className="board-head">
        <span>任务中心</span>
        <span>{active.length}</span>
      </h3>
      <div className="center-bar">
        <span className={center.schedulerAway ? 'is-warn' : ''}>
          {center.schedulerAway ? '主会话不在：在做的照做，交了的等它回来验' : '主会话在调度'}
        </span>
        <button
          type="button"
          className="center-pause"
          disabled={toggling}
          onClick={() => toggle(center.paused)}
        >
          {center.paused ? '接着领活' : '暂停领活'}
        </button>
      </div>
      {toggleProblem !== '' && (
        <p className="center-note" role="alert">
          {toggleProblem}
        </p>
      )}
      {center.paused && <p className="center-note">已暂停：在做的停在原地，不再领新的</p>}
      {center.storeProblem !== '' && <p className="center-note">{center.storeProblem}</p>}
      <ReportPanel reports={center.reports} />
      <div className="center-filters" role="group" aria-label="按状态看">
        {FILTERS.map((item) => {
          const count = active.filter(item.match).length;
          return (
            <button
              key={item.key}
              type="button"
              className="center-filter"
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
              <span className="center-filter-count">{count}</span>
            </button>
          );
        })}
      </div>
      {filter === 'all' ? nodes('') : flat(FILTERS.find((item) => item.key === filter)?.match)}
      {finished.length > 0 && (
        <button
          type="button"
          className="center-more"
          aria-expanded={showFinished}
          onClick={() => setShowFinished(!showFinished)}
        >
          {showFinished ? '收起做完的' : `做完的 ${finished.length} 件`}
        </button>
      )}
    </section>
  );
}
