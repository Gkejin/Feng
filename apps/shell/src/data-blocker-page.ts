/**
 * 数据目录写不进去时的挡板：三栏不出，窗口中间一块，照「首次启动」规格的字和三个按钮。
 * 这时基座没起，界面取不到，所以由壳自己给这一张页；色值、字号取 tokens.css 的浅色现值。
 */

export interface DataBlock {
  /** 写不进去的那个目录。 */
  readonly path: string;
  /** 一句原因。 */
  readonly reason: string;
}

/** 和启动页同一条策略：没有任何外部资源，只放行内联样式和脚本。 */
export const DATA_BLOCKER_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function dataBlockerPageHtml(block: DataBlock): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>风</title>
    <style>
      html,
      body {
        margin: 0;
        height: 100%;
        background: #f4f2ec;
        color: #1e1d1a;
        font-family: 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
      }
      main {
        box-sizing: border-box;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
      }
      section {
        max-width: 480px;
        width: 100%;
      }
      h1 {
        margin: 0 0 12px;
        font-family: 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', serif;
        font-size: 24px;
        line-height: 32px;
        font-weight: 600;
      }
      p {
        margin: 0;
        font-size: 15px;
        line-height: 26px;
        color: #55524a;
        overflow-wrap: anywhere;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-top: 24px;
      }
      button {
        min-height: 34px;
        padding: 0 16px;
        border-radius: 8px;
        font: inherit;
        font-size: 14px;
        line-height: 22px;
        cursor: pointer;
      }
      button:focus-visible {
        outline: 2px solid #2f6aa3;
        outline-offset: 2px;
      }
      .btn-primary {
        border: 1px solid #b4432c;
        background: #b4432c;
        color: #ffffff;
        font-weight: 600;
      }
      .btn {
        border: 1px solid #857e6d;
        background: #ffffff;
        color: #1e1d1a;
      }
      .btn:hover {
        background: #f0ede6;
      }
      .link-btn {
        min-height: 24px;
        padding: 0 4px;
        border: 0;
        background: transparent;
        color: #2f6aa3;
        font-size: 13px;
        line-height: 20px;
      }
      .link-btn:hover {
        text-decoration: underline;
      }
      #result {
        margin-top: 12px;
        font-size: 13px;
        line-height: 20px;
        color: #8f2a1c;
        min-height: 20px;
      }
    </style>
  </head>
  <body>
    <main>
      <section role="alert">
        <h1>数据存不进去</h1>
        <p>风的数据放在 ${escapeHtml(block.path)}，这次写不进去：${escapeHtml(block.reason)}</p>
        <div class="actions">
          <button class="btn-primary" id="retry" type="button">再试一次</button>
          <button class="btn" id="choose" type="button">换个数据目录</button>
          <button class="link-btn" id="logs" type="button">打开日志文件夹</button>
        </div>
        <div id="result" aria-live="polite"></div>
      </section>
    </main>
    <script>
      (() => {
        const api = window.fengApp;
        const result = document.getElementById('result');
        const show = (outcome) => {
          result.textContent = outcome && outcome.ok === false && outcome.reason ? outcome.reason : '';
        };
        const run = (action) => async () => {
          try {
            show(await action());
          } catch (error) {
            show({ ok: false, reason: '没办成，再试一次' });
          }
        };
        document.getElementById('retry').addEventListener('click', run(() => api.retryDataRoot()));
        document.getElementById('choose').addEventListener('click', run(() => api.chooseDataRoot()));
        document.getElementById('logs').addEventListener('click', run(() => api.openLogsFolder()));
        document.getElementById('retry').focus();
      })();
    </script>
  </body>
</html>
`;
}
