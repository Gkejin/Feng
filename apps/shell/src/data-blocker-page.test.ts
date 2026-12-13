import { describe, expect, it } from 'vitest';
import { DATA_BLOCKER_PAGE_CSP, dataBlockerPageHtml } from './data-blocker-page';

describe('dataBlockerPageHtml', () => {
  const html = dataBlockerPageHtml({ path: '<script>x', reason: '盘满了' });

  it('说清数据存不进去、存在哪、为什么', () => {
    expect(html).toContain('数据存不进去');
    expect(html).toContain('盘满了');
  });

  it('目录名当文本转义，不当标签', () => {
    expect(html).toContain('&lt;script&gt;x');
    expect(html).not.toContain('<script>x');
  });

  it('三个按钮都在，各自调预加载那三个接口', () => {
    expect(html).toContain('id="retry"');
    expect(html).toContain('id="choose"');
    expect(html).toContain('id="logs"');
    expect(html).toContain('retryDataRoot()');
    expect(html).toContain('chooseDataRoot()');
    expect(html).toContain('openLogsFolder()');
  });
});

describe('DATA_BLOCKER_PAGE_CSP', () => {
  it('没有任何外部资源', () => {
    expect(DATA_BLOCKER_PAGE_CSP).toContain("default-src 'none'");
  });
});
