/** 中栏：正文编辑与执笔。生成时正文实时出现在编辑区，可以随时停止。 */
import { useEffect, useRef, useState } from 'react';
import type { ContextOverrides, Id, Issue, Scene } from '../../src/core/types';
import type { GenerateResult } from '../../src/core/types';
import { Button, ErrorLine, Modal, useAction, useClient } from './kit';

export interface EditorHandle {
  select(start: number, end: number): void;
}

export function SceneEditor(props: {
  sceneId: Id;
  overrides: ContextOverrides;
  onIssues: (issues: Issue[]) => void;
  onChanged: () => void;
  registerHandle: (h: EditorHandle) => void;
}) {
  const client = useClient();
  const { run, error, setError } = useAction();
  const [scene, setScene] = useState<Scene | null>(null);
  const [text, setText] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [openings, setOpenings] = useState<string[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    setScene(null);
    void client.call<Scene>('getScene', { id: props.sceneId }).then((s) => {
      if (!alive) return;
      setScene(s);
      setText(s.text);
    });
    return () => {
      alive = false;
    };
  }, [client, props.sceneId]);

  const { registerHandle } = props;
  useEffect(() => {
    registerHandle({
      select(start, end) {
        const el = ref.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(start, end);
        // 粗略滚动到选区附近
        const ratio = start / Math.max(1, el.value.length);
        el.scrollTop = ratio * el.scrollHeight - el.clientHeight / 3;
      },
    });
    // 句柄内部通过 ref 取最新的编辑区；registerHandle 是 setState，引用不变，只登记一次。
  }, [registerHandle]);

  // 流式正文
  useEffect(() => {
    if (!requestId) return;
    return client.onEvent((e) => {
      if (e.type === 'delta' && e.requestId === requestId) setText((t) => t + e.text);
      // 分段写（经风代发时）：新的一段另起一行，并告诉用户写到第几段了。
      if (e.type === 'segment' && e.requestId === requestId) {
        if (e.index > 1) setText((t) => t.replace(/\s+$/u, '') + '\n');
        setNote(`这一场分 ${e.total} 段写，正在写第 ${e.index} 段……`);
      }
    });
  }, [client, requestId]);

  const save = (value: string) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      dirty.current = false;
      void client
        .call('saveSceneText', { sceneId: props.sceneId, text: value })
        .then(props.onChanged);
    }, 800);
  };

  const generate = (mode: 'fresh' | 'continue') =>
    run(async () => {
      if (!scene) return;
      if (
        mode === 'fresh' &&
        text.trim() &&
        !window.confirm('重新写会覆盖当前正文（原文会存进版本记录）。继续？')
      )
        return;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        await client.call('saveSceneText', { sceneId: scene.id, text });
      }
      const id = client.newRequestId();
      setRequestId(id);
      setNote(null);
      if (mode === 'fresh') setText('');
      else setText((t) => t.replace(/\s+$/u, '') + '\n');
      try {
        const r = await client.call<GenerateResult>('generateScene', {
          sceneId: scene.id,
          mode,
          requestId: id,
          overrides: props.overrides,
        });
        setText(r.text);
        props.onIssues(r.issues);
        const cost = r.cost !== null ? `，约 ${r.cost.toFixed(4)} ${r.currency}` : '';
        setNote(
          r.status === 'aborted'
            ? '已停止，写到的部分已保存。'
            : `写完了：输入 ${r.inputTokens}、输出 ${r.outputTokens} token${cost}。${r.finishReason === 'length' ? '模型达到长度上限被截断，可以点“续写”。' : ''}`,
        );
      } finally {
        setRequestId(null);
        const s = await client.call<Scene>('getScene', { id: scene.id });
        setScene(s);
        setText(s.text);
        props.onChanged();
      }
    });

  const stop = () => {
    if (requestId) void client.call('abort', { requestId });
  };

  const askOpenings = () =>
    run(async () => {
      if (!scene) return;
      const r = await client.call<{ openings: string[] }>('generateOpenings', {
        sceneId: scene.id,
        overrides: props.overrides,
      });
      setOpenings(r.openings);
    });

  const pickOpening = (o: string) =>
    run(async () => {
      if (!scene) return;
      await client.call('applyOpening', { sceneId: scene.id, text: o });
      setText(o);
      setOpenings(null);
      await generate('continue');
    });

  if (!scene)
    return (
      <div className="flex-1 p-[var(--space-6)] text-[length:var(--text-base)] text-muted-foreground">
        载入中…
      </div>
    );
  const words = text.replace(/\s/gu, '').length;
  const generating = !!requestId;

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-[var(--space-2)] border-b border-border px-[var(--space-4)] py-[var(--space-2)]">
        <input
          className="flex-1 bg-transparent text-[length:var(--text-lg)] font-semibold outline-none"
          value={scene.title}
          placeholder="场景标题"
          onChange={(e) => setScene({ ...scene, title: e.target.value })}
          onBlur={() =>
            void client
              .call('updateScene', { id: scene.id, patch: { title: scene.title } })
              .then(props.onChanged)
          }
        />
        <span className="text-[length:var(--text-label)] text-muted-foreground">
          {words} / {scene.targetWords} 字
        </span>
        {generating ? (
          <Button kind="danger" onClick={stop}>
            停止
          </Button>
        ) : (
          <>
            <Button onClick={() => void askOpenings()} title="先看三个不同的开头，挑一个再往下写">
              三个开头
            </Button>
            <Button onClick={() => void generate('continue')} disabled={!text.trim()}>
              续写
            </Button>
            <Button kind="primary" onClick={() => void generate('fresh')}>
              写这一场
            </Button>
          </>
        )}
      </div>
      <ErrorLine error={error} />
      {note ? (
        <p className="mx-[var(--space-4)] mt-[var(--space-2)] text-[length:var(--text-label)] text-muted-foreground">
          {note}{' '}
          <button type="button" className="underline" onClick={() => setNote(null)}>
            知道了
          </button>
        </p>
      ) : null}
      <textarea
        ref={ref}
        className="flex-1 resize-none bg-transparent px-[var(--space-8)] py-[var(--space-6)] font-serif text-[length:var(--text-lg)] leading-[var(--leading-base)] outline-none"
        value={text}
        readOnly={generating}
        placeholder="还没有正文。先在右边把场景卡填好，再点“写这一场”。也可以自己先写几句，再点“续写”。"
        onChange={(e) => {
          dirty.current = true;
          setText(e.target.value);
          setError(null);
          save(e.target.value);
        }}
      />
      {openings ? (
        <Modal title="挑一个开头" onClose={() => setOpenings(null)}>
          <p className="mb-[var(--space-3)] text-[length:var(--text-label)] text-muted-foreground">
            挑中的开头会写进正文，然后接着往下写。
          </p>
          {openings.map((o, i) => (
            <div
              key={i}
              className="mb-[var(--space-3)] rounded border border-border p-[var(--space-3)]"
            >
              <p className="mb-[var(--space-2)] whitespace-pre-wrap font-serif text-[length:var(--text-base)] leading-[var(--leading-base)]">
                {o}
              </p>
              <Button small kind="primary" onClick={() => void pickOpening(o)}>
                用这个
              </Button>
            </div>
          ))}
        </Modal>
      ) : null}
    </main>
  );
}
