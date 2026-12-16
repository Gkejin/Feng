/**
 * 「我的资源」整页：顶栏标题和「新增资源」，下面一张张资源卡，快到期的排在最前（后端排好）。
 * 四种状态都有交代：正在读、读失败（带重试）、还没记任何资源、有内容；长名字、长权益不撑破卡片。
 */
import { Icon, PageActions, useHost, type PluginHost } from '@host';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, isChangeEvent, STATE_EVENT } from './api';
import { RemoveDialog, ResourceDialog } from './Dialogs';
import {
  dateKindLabel,
  draftOf,
  emptyDraft,
  expiryText,
  payloadOf,
  planLine,
  promoLine,
  resourcesOf,
  sourceLine,
  statusLabel,
  summaryLine,
  type ResourceDraft,
  type ResourceView,
} from './model';

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'ready' };

type DialogState =
  | null
  | { readonly kind: 'add' }
  | { readonly kind: 'edit'; readonly resource: ResourceView }
  | { readonly kind: 'remove'; readonly resource: ResourceView };

interface Notice {
  readonly tone: 'ok' | 'warn';
  readonly text: string;
}

export function MyResourcesPage() {
  const host = useHost();
  return <ResourcesBoard host={host} />;
}

function ResourcesBoard({ host }: { readonly host: PluginHost }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [resources, setResources] = useState<ResourceView[]>([]);
  const [today, setToday] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const alive = useRef(true);
  // 已经读出过清单时，后来的刷新失败只给一条提示，不把整页换成错误。
  const loaded = useRef(false);

  const refresh = useCallback(async () => {
    const reply = await ask(host, 'resources.list');
    if (!alive.current) return;
    if (!reply.ok) {
      if (loaded.current) setNotice({ tone: 'warn', text: `清单没刷新：${reply.error}` });
      else setLoad({ kind: 'error', error: reply.error });
      return;
    }
    loaded.current = true;
    setResources(resourcesOf(reply.fields['resources']));
    setToday(typeof reply.fields['today'] === 'string' ? reply.fields['today'] : '');
    const backendNotice = reply.fields['notice'];
    if (typeof backendNotice === 'string' && backendNotice !== '') {
      setNotice({ tone: 'warn', text: backendNotice });
    }
    setLoad({ kind: 'ready' });
  }, [host]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const stopChange = host.events.on(STATE_EVENT, (event) => {
      if (isChangeEvent(event)) void refresh();
    });
    const stopConnection = host.connection.on((connected) => {
      if (connected) void refresh();
    });
    return () => {
      alive.current = false;
      stopChange();
      stopConnection();
    };
  }, [host, refresh]);

  const closeDialog = (): void => {
    setDialog(null);
    setDialogError('');
  };

  const submitAdd = async (draft: ResourceDraft): Promise<void> => {
    setBusy(true);
    setDialogError('');
    const reply = await ask(host, 'resources.add', { fields: payloadOf(draft) });
    if (!alive.current) return;
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: `记下了「${draft.name.trim()}」` });
    await refresh();
  };

  const submitEdit = async (resource: ResourceView, draft: ResourceDraft): Promise<void> => {
    setBusy(true);
    setDialogError('');
    const reply = await ask(host, 'resources.update', {
      id: resource.id,
      baseUpdatedAt: resource.updatedAt,
      fields: payloadOf(draft),
    });
    if (!alive.current) return;
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      if (reply.stale) await refresh();
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: `改好了「${draft.name.trim()}」` });
    await refresh();
  };

  const confirmRemove = async (resource: ResourceView): Promise<void> => {
    setBusy(true);
    setDialogError('');
    const reply = await ask(host, 'resources.remove', { id: resource.id });
    if (!alive.current) return;
    setBusy(false);
    if (!reply.ok) {
      setDialogError(reply.error);
      return;
    }
    closeDialog();
    setNotice({ tone: 'ok', text: `删掉了「${resource.name}」` });
    await refresh();
  };

  const summary = summaryLine(resources);

  return (
    <div className="mr-page">
      {/* 页名由统一页头写一次；「新增资源」放进页头右侧（走查第 48、54 条）。 */}
      <PageActions>
        <button
          type="button"
          className="btn btn-primary mr-add"
          disabled={load.kind !== 'ready'}
          onClick={() => {
            setDialogError('');
            setDialog({ kind: 'add' });
          }}
        >
          <Icon name="plus" small />
          新增资源
        </button>
      </PageActions>
      <div className="page-content mr-inner">
        <p className="mr-subtitle">
          记下自己有哪些订阅和权益，快到期前 3 天发系统通知；AI 派活前也能查这份清单，只读不改。
        </p>

        {summary === '' ? null : <p className="mr-summary">{summary}</p>}

        {notice === null ? null : (
          <p
            className={notice.tone === 'ok' ? 'mr-notice is-ok' : 'mr-notice is-warn'}
            role="status"
          >
            {notice.text}
            <button
              type="button"
              className="mr-notice-close"
              aria-label="关掉这条提示"
              onClick={() => setNotice(null)}
            >
              <Icon name="x" small />
            </button>
          </p>
        )}

        <div className="mr-body">
          {load.kind === 'loading' ? (
            <p className="mr-state is-loading" aria-busy="true" role="status">
              正在读我的资源…
            </p>
          ) : load.kind === 'error' ? (
            <div className="mr-state is-error" role="alert">
              <p>我的资源没读出来：{load.error}</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setLoad({ kind: 'loading' });
                  void refresh();
                }}
              >
                重试
              </button>
            </div>
          ) : resources.length === 0 ? (
            <div className="mr-state is-empty">
              <p className="mr-empty-title">还没记任何资源</p>
              <p>点「新增资源」，写上名称、续费或到期日和有哪些权益；快到期时风会提醒你。</p>
            </div>
          ) : (
            <ul className="mr-list">
              {resources.map((resource) => (
                <ResourceCard
                  key={resource.id}
                  resource={resource}
                  today={today}
                  onEdit={() => {
                    setDialogError('');
                    setDialog({ kind: 'edit', resource });
                  }}
                  onRemove={() => {
                    setDialogError('');
                    setDialog({ kind: 'remove', resource });
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </div>

      {dialog?.kind === 'add' ? (
        <ResourceDialog
          title="新增资源"
          initial={emptyDraft()}
          busy={busy}
          error={dialogError}
          submitLabel="保存"
          onSubmit={(draft) => void submitAdd(draft)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'edit' ? (
        <ResourceDialog
          title={`编辑「${dialog.resource.name}」`}
          initial={draftOf(dialog.resource)}
          busy={busy}
          error={dialogError}
          submitLabel="保存修改"
          onSubmit={(draft) => void submitEdit(dialog.resource, draft)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'remove' ? (
        <RemoveDialog
          resource={dialog.resource}
          busy={busy}
          error={dialogError}
          onConfirm={() => void confirmRemove(dialog.resource)}
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}

/** 卡片的提醒色：日子已过和快到期用颜色加文字一起标，不只靠颜色。 */
function urgencyClass(resource: ResourceView): string {
  if (resource.expiry.kind === 'overdue') return 'mr-due is-overdue';
  if (resource.expiry.kind === 'soon') return 'mr-due is-soon';
  return 'mr-due';
}

function ResourceCard({
  resource,
  today,
  onEdit,
  onRemove,
}: {
  readonly resource: ResourceView;
  readonly today: string;
  readonly onEdit: () => void;
  readonly onRemove: () => void;
}) {
  const plan = planLine(resource);
  const source = sourceLine(resource);
  const urgent = resource.expiry.kind === 'soon' || resource.expiry.kind === 'overdue';
  const due = expiryText(resource);
  return (
    <li className={urgent ? 'mr-card is-urgent' : 'mr-card'}>
      <div className="mr-card-head">
        <h2 className="mr-card-name" title={resource.name}>
          {resource.name}
        </h2>
        <span className={`mr-tag is-${resource.status}`}>{statusLabel(resource.status)}</span>
        {due === '' ? null : (
          <span className={urgencyClass(resource)}>
            {urgent ? <Icon name="clock" small /> : null}
            {due}
          </span>
        )}
      </div>
      {plan === '' ? null : <p className="mr-card-meta">{plan}</p>}
      {resource.date === '' ? null : (
        <p className="mr-card-meta">
          {dateKindLabel(resource.dateKind)} {resource.date}
        </p>
      )}
      {resource.benefits.length === 0 ? null : (
        <ul className="mr-benefits" aria-label="权益">
          {resource.benefits.map((benefit, at) => (
            <li className="mr-benefit" key={at}>
              <p className="mr-benefit-what">
                {benefit.what === '' ? '（没写是什么）' : benefit.what}
                {benefit.quota === '' ? null : (
                  <span className="mr-benefit-quota">{benefit.quota}</span>
                )}
              </p>
              {benefit.howTo === '' ? null : <p className="mr-benefit-how">{benefit.howTo}</p>}
              {benefit.aiUsers.length === 0 ? null : (
                <p className="mr-benefit-ai">能用的 AI：{benefit.aiUsers.join('、')}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {resource.promos.length === 0 ? null : (
        <ul className="mr-promos" aria-label="临时活动">
          {resource.promos.map((promo, at) => (
            <li className="mr-promo" key={at}>
              活动：{promoLine(promo, today)}
            </li>
          ))}
        </ul>
      )}
      {source === '' ? null : <p className="mr-card-source">{source}</p>}
      <div className="mr-card-actions">
        <button
          type="button"
          className="btn"
          aria-label={`编辑「${resource.name}」`}
          onClick={onEdit}
        >
          编辑
        </button>
        <button
          type="button"
          className="btn"
          aria-label={`删除「${resource.name}」`}
          onClick={onRemove}
        >
          删除
        </button>
      </div>
    </li>
  );
}
