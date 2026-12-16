/**
 * 画布整页：左边是画布清单和「新建画布」，右边是当前画布。
 * 清单按名字排，点哪张亮哪张；每行能改名、删除（右键、Shift+F10 或行尾「更多」）。
 * 成员用画布工具新建了画布，或者别处改名、删除了，清单跟着刷新。
 */
import { ReactFlowProvider } from '@xyflow/react';
import { Icon, useHost } from '@host';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { ask, changedOf, summariesOf, type CanvasSummary } from './api';
import { Board } from './Board';
import { CanvasList } from './CanvasList';
import { sortedByName } from './flow-model';
import { listErrorOf, reasonOf, type ListError } from './list-error';
import { cancelsOnKey } from './name-keys';
import {
  finishPlace,
  pendingPlace,
  placeTarget,
  readLastOpened,
  subscribePlace,
  UNTITLED_CANVAS,
  writeLastOpened,
} from './place-request';
import { IMPORT_SWITCH_NOTE, switchBlocked } from './switch-lock';
import type { PluginHost } from '@host';

export function CanvasPage() {
  const host = useHost();
  const place = useSyncExternalStore(subscribePlace, pendingPlace, pendingPlace);
  const [canvases, setCanvases] = useState<CanvasSummary[] | null>(null);
  const [listError, setListError] = useState<ListError | null>(null);
  const [current, setCurrent] = useState('');
  const [creating, setCreating] = useState(false);
  // 画板正在导入图片：换画布的入口灰掉，导完或没成再放开。
  const [importing, setImporting] = useState(false);

  const refresh = useCallback(async (): Promise<CanvasSummary[]> => {
    const reply = await ask(host, 'canvas.list');
    if (!reply.ok) {
      setListError(listErrorOf(reply.error));
      setCanvases([]);
      return [];
    }
    const list = sortedByName(summariesOf(reply.fields['canvases']));
    setListError(null);
    setCanvases(list);
    return list;
  }, [host]);

  useEffect(() => {
    void refresh().then((list) => {
      const last = readLastOpened();
      setCurrent((name) =>
        name === ''
          ? placeTarget(
              list.map((item) => item.name),
              last,
            )
          : name,
      );
    });
  }, [refresh]);

  useEffect(() => {
    if (current !== '') writeLastOpened(current);
  }, [current]);

  // 对话里「放进画布」：落到最近打开的那张；清单空了先建一张「未命名画布」。导入中先不换，导完再放。
  const placing = useRef(0);
  useEffect(() => {
    if (place === null || canvases === null || importing || placing.current === place.seq) return;
    placing.current = place.seq;
    const names = canvases.map((item) => item.name);
    const target =
      current !== '' && names.includes(current) ? current : placeTarget(names, readLastOpened());
    if (target !== '') {
      setCurrent(target);
      return;
    }
    void ask(host, 'canvas.create', { name: UNTITLED_CANVAS }).then((reply) => {
      if (!reply.ok) {
        setListError({ text: `没能新建画布来放图：${reasonOf(reply.error)}`, detail: reply.error });
        finishPlace(place);
        return;
      }
      setCurrent(UNTITLED_CANVAS);
      void refresh();
    });
  }, [place, canvases, importing, current, host, refresh]);

  const created = useCallback(
    (name: string) => {
      setCreating(false);
      // 起名时那边开始导入了：新画布照样建好、进清单，导完再点过去。
      if (!switchBlocked(name, current, importing)) setCurrent(name);
      void refresh();
    },
    [refresh, current, importing],
  );

  // 当前画板的「把没存的存掉」：改名、删除正在看的那张前先调一下。
  const flushRef = useRef<() => Promise<void>>(() => Promise.resolve());
  // 改名：正在看的那张跟着换名字；清单刷新。
  const renamed = useCallback(
    (from: string, to: string) => {
      setCurrent((name) => (name === from ? to : name));
      void refresh();
    },
    [refresh],
  );
  // 删除：删的是正在看的那张就换到清单里的下一张（没有了就留空状态）。
  const deleted = useCallback(
    (name: string) => {
      void refresh().then((list) => {
        setCurrent((shown) =>
          shown === name ? (list.find((item) => item.name !== name)?.name ?? '') : shown,
        );
      });
    },
    [refresh],
  );

  // 别处动了清单（成员新建了画布、另一个窗口改名或删除）：刷新；正在看的那张被改名就跟过去。
  useEffect(
    () =>
      host.events.on('canvas/state', (event) => {
        const changed = changedOf(event);
        if (changed === null || (changed['list'] !== true && changed['by'] !== 'member')) return;
        const renamedTo = changed['renamed'];
        if (
          typeof renamedTo === 'object' &&
          renamedTo !== null &&
          typeof (renamedTo as Record<string, unknown>)['from'] === 'string' &&
          typeof (renamedTo as Record<string, unknown>)['to'] === 'string'
        ) {
          const { from, to } = renamedTo as { from: string; to: string };
          setCurrent((name) => (name === from ? to : name));
        }
        void refresh().then((list) => {
          setCurrent((shown) =>
            shown !== '' && !list.some((item) => item.name === shown)
              ? (list[0]?.name ?? '')
              : shown,
          );
        });
      }),
    [host, refresh],
  );

  const empty = canvases !== null && canvases.length === 0;
  // 还没有画布、左栏没东西可放时收起左栏，空状态在整页居中；点「新建画布」起名时左栏再展开。
  const bare = empty && !creating && !importing && listError === null;

  return (
    <div className={bare ? 'cv-page is-bare' : 'cv-page'}>
      <nav className="cv-list" aria-label="画布清单">
        {/* 一屏一个主动作：还没有画布时只留中间空状态的「新建画布」，有了画布左栏顶上才出。 */}
        {creating ? (
          <NewCanvasForm host={host} onDone={created} onCancel={() => setCreating(false)} />
        ) : empty ? null : (
          <button
            type="button"
            className="btn cv-new"
            disabled={importing}
            title={importing ? IMPORT_SWITCH_NOTE : undefined}
            onClick={() => setCreating(true)}
          >
            <Icon name="plus" />
            新建画布
          </button>
        )}
        {importing ? (
          <p className="cv-hint" role="status">
            {IMPORT_SWITCH_NOTE}
          </p>
        ) : null}
        {listError === null ? null : (
          <div className="cv-error" role="alert">
            <p>{listError.text}</p>
            <details className="cv-error-detail">
              <summary>详情</summary>
              <code>{listError.detail}</code>
            </details>
          </div>
        )}
        <CanvasList
          host={host}
          canvases={canvases ?? []}
          current={current}
          importing={importing}
          onPick={setCurrent}
          onRenamed={renamed}
          onDeleted={deleted}
          beforeChange={async (name) => {
            if (name === current) await flushRef.current();
          }}
        />
      </nav>
      <div className="cv-stage">
        {current !== '' ? (
          <ReactFlowProvider key={current}>
            <Board
              host={host}
              name={current}
              place={place}
              onSaved={() => void refresh()}
              onImportingChange={setImporting}
              flushRef={flushRef}
            />
          </ReactFlowProvider>
        ) : empty && !creating ? (
          <div className="cv-empty">
            <p>还没有画布，新建一个就会自动建好文件夹</p>
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              新建画布
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NewCanvasForm({
  host,
  onDone,
  onCancel,
}: {
  readonly host: PluginHost;
  readonly onDone: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '' || busy) return;
    setBusy(true);
    const reply = await ask(host, 'canvas.create', { name: trimmed });
    setBusy(false);
    if (reply.ok) onDone(trimmed);
    else setError(reply.error);
  };

  return (
    <form className="cv-new-form" onSubmit={(event) => void submit(event)}>
      <input
        className="cv-input"
        value={name}
        placeholder="画布名字"
        aria-label="新画布的名字"
        aria-invalid={error === '' ? undefined : true}
        // 点了「新建画布」就是要马上起名，焦点直接落进来。
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
          setError('');
        }}
        onKeyDown={(event) => {
          // 输入法拼字时的 Esc 是取消拼字，不收起起名框。
          if (cancelsOnKey(event.key, event.nativeEvent.isComposing)) onCancel();
        }}
      />
      {error === '' ? null : (
        <p className="cv-error" role="alert">
          {error}
        </p>
      )}
      <div className="cv-new-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || name.trim() === ''}>
          {busy ? '正在新建…' : '新建'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}
