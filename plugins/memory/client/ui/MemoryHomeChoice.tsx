import { useCallback, useEffect, useRef, useState } from 'react';
import { chooseMemoryHome, getMemoryHomeState, messageOf, useHostConnected } from '@host';
import { HOME_UNKNOWN_TEXT, homeCreateFailedText, settleMemoryHome } from './memory-home-choice';

const SEEN_KEY = 'feng.memoryHomeCardSeen';

/** 路径只给最后一段：完整路径放悬停，免得一串 C:\Users\… 吓人。 */
function shortName(dir: string): string {
  const parts = dir.split(/[\\/]/).filter((part) => part !== '');
  return parts.at(-1) ?? dir;
}

/**
 * 第一次打开不再拦着先选记忆：「我的」是空的、规则路径也没设过时，后台直接新建一份空白的，
 * 再在中栏顶上出一张可关的小卡，说清记在哪、以前用过别的记忆文件夹也能换。关掉记在本机，不再出现。
 * 依据：项目/风/调研/界面参考/首次打开/首次打开.md「定下的做法」第 4 条。
 */
export function MemoryHomeChoiceDialog({ connected }: { readonly connected: boolean }) {
  const [dir, setDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  // 查不到记忆文件夹的状态（后台刚连上、记忆插件还没好）：不算失败，给「再试一次」。
  const [unknown, setUnknown] = useState(false);
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const check = useCallback(async (): Promise<void> => {
    setChecking(true);
    setUnknown(false);
    setProblem('');
    const outcome = await settleMemoryHome({
      getState: getMemoryHomeState,
      createBlank: () => chooseMemoryHome('blank'),
      wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
      alive: () => alive.current,
      reasonOf: messageOf,
    });
    if (!alive.current || outcome === null) return;
    setChecking(false);
    if (outcome.kind === 'created') setDir(outcome.dir);
    else if (outcome.kind === 'unknown') setUnknown(true);
    else if (outcome.kind === 'create-failed') setProblem(homeCreateFailedText(outcome.reason));
  }, []);

  useEffect(() => {
    if (!connected || window.localStorage.getItem(SEEN_KEY) === '1') return;
    void check();
  }, [connected, check]);

  function close(): void {
    window.localStorage.setItem(SEEN_KEY, '1');
    setDir('');
    setProblem('');
    setUnknown(false);
  }

  async function pickExisting(): Promise<void> {
    setBusy(true);
    setProblem('');
    try {
      const result = await chooseMemoryHome('existing');
      if (result.ok) close();
      else if (result.canceled !== true)
        setProblem(`没能换成这个文件夹：${result.reason ?? '没收到原因'}。再选一次`);
    } catch (error: unknown) {
      setProblem(`没能换成这个文件夹：${messageOf(error)}。再选一次`);
    } finally {
      setBusy(false);
    }
  }

  if (unknown) {
    return (
      <section
        className="memory-home-card"
        data-testid="memory-home-choice"
        aria-label="记忆存放位置"
      >
        <p className="memory-home-text" role="status" data-testid="memory-home-unknown">
          {HOME_UNKNOWN_TEXT}
        </p>
        <div className="memory-home-actions">
          <button
            className="btn"
            type="button"
            data-testid="memory-home-retry"
            disabled={checking}
            onClick={() => void check()}
          >
            {checking ? '正在查…' : '再试一次'}
          </button>
          <button className="btn btn-primary" type="button" onClick={() => setUnknown(false)}>
            知道了
          </button>
        </div>
      </section>
    );
  }

  if (dir === '' && problem === '') return null;

  return (
    <section
      className="memory-home-card"
      data-testid="memory-home-choice"
      aria-label="记忆存放位置"
    >
      {dir !== '' ? (
        <p className="memory-home-text">
          风会把你的习惯记在
          <span className="memory-home-dir" title={dir}>
            「{shortName(dir)}」
          </span>
          文件夹里，以前用过别的记忆文件夹也能换过来，以后在记忆页右上角「设置」里随时能换。
        </p>
      ) : null}
      {problem !== '' ? (
        <p className="field-error" role="alert" data-testid="memory-home-problem">
          {problem}
        </p>
      ) : null}
      <div className="memory-home-actions">
        <button
          className="btn"
          type="button"
          data-testid="memory-home-pick"
          disabled={busy}
          onClick={() => void pickExisting()}
        >
          {busy ? '等你选…' : '换用已有文件夹'}
        </button>
        <button
          className="btn btn-primary"
          type="button"
          data-testid="memory-home-blank"
          disabled={busy}
          onClick={close}
        >
          知道了
        </button>
      </div>
    </section>
  );
}

/** 插槽里的这份：连上基座才去问记忆接在哪，连接状态由宿主给。 */
export function MemoryHomeCard() {
  return <MemoryHomeChoiceDialog connected={useHostConnected()} />;
}
