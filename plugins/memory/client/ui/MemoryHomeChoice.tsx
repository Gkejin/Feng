import { useEffect, useState } from 'react';
import { chooseMemoryHome, getMemoryHomeState, messageOf, useHostConnected } from '@host';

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

  useEffect(() => {
    if (!connected || window.localStorage.getItem(SEEN_KEY) === '1') return;
    let alive = true;
    void (async () => {
      try {
        const state = await getMemoryHomeState();
        if (!alive || !state.needsChoice) return;
        const result = await chooseMemoryHome('blank');
        if (!alive) return;
        if (result.ok) setDir(result.dir ?? state.dir);
        else
          setProblem(
            `没能建好记忆文件夹：${result.reason ?? '没收到原因'}。到设置的「记忆」里再选一次`,
          );
      } catch (error: unknown) {
        if (alive)
          setProblem(`没能建好记忆文件夹：${messageOf(error)}。到设置的「记忆」里再选一次`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [connected]);

  function close(): void {
    window.localStorage.setItem(SEEN_KEY, '1');
    setDir('');
    setProblem('');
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
          文件夹里，以前用过别的记忆文件夹也能换过来，以后在设置的「记忆」里随时能换。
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
