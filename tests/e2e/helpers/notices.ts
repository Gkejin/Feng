import { expect, type Page } from '@playwright/test';

/**
 * 提示条不压住输入框区的按钮（t1821）：栈里凑够两条提示条（真的不够就临时补一条样子一样的），
 * 断言输入框区每个看得见的按钮中心点最上层还是它自己，也就是不用先关提示条就能直接点到；
 * 量完把临时补的那条收掉，不影响后面的截图和断言。
 */
export async function expectComposerButtonsReachable(page: Page): Promise<void> {
  await expect(page.locator('.col-center .composer')).toBeVisible();
  const added = await page.evaluate(() => {
    const stack = document.querySelector('[data-testid="notice-stack"]');
    if (stack === null) return 0;
    let count = 0;
    while (stack.childElementCount < 2) {
      const bar = document.createElement('div');
      bar.className = 'app-notice';
      bar.dataset['e2eFake'] = '1';
      bar.setAttribute('role', 'status');
      bar.textContent = '端到端临时补的提示条：量输入框区的按钮有没有被盖住';
      stack.append(bar);
      count += 1;
    }
    return count;
  });
  await expect(page.locator('[data-testid="notice-stack"]')).toHaveAttribute(
    'data-anchor',
    'composer',
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const composer = document.querySelector('.col-center .composer');
        if (composer === null) return ['没有输入框区'];
        return [...composer.querySelectorAll('button')]
          .filter((button) => button.getClientRects().length > 0)
          .filter((button) => {
            const r = button.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return hit === null || !button.contains(hit);
          })
          .map((button) => button.getAttribute('aria-label') ?? button.textContent ?? '');
      }),
    )
    .toEqual([]);
  if (added > 0) {
    await page.evaluate(() => {
      for (const bar of document.querySelectorAll('[data-e2e-fake="1"]')) bar.remove();
    });
  }
}

/**
 * 整页开着、有提示条时底部按钮能点到（t2075）：提示条压在整页之上，整页底边让到提示条上沿再往上 8。
 * 栈里没有提示条就临时补一条；整页里每个按钮只量它在各层滚动区里露出来的那块（滚到区外的要先滚，不算被盖），
 * 断言露出来的那块不和提示条叠、中心点最上层是它自己；量完收掉补的那条。
 */
export async function expectPageButtonsClearOfNotices(
  page: Page,
  pageSelector: string,
): Promise<void> {
  await expect(page.locator(pageSelector)).toBeVisible();
  const added = await page.evaluate(() => {
    const stack = document.querySelector('[data-testid="notice-stack"]');
    if (stack === null || stack.childElementCount > 0) return 0;
    const bar = document.createElement('div');
    bar.className = 'app-notice';
    bar.dataset['e2eFake'] = '1';
    bar.setAttribute('role', 'status');
    bar.textContent = '端到端临时补的提示条：量整页底部按钮有没有被盖住';
    stack.append(bar);
    return 1;
  });
  await expect
    .poll(() =>
      page.evaluate((selector) => {
        const root = document.querySelector(selector);
        const stack = document.querySelector('[data-testid="notice-stack"]');
        if (root === null || stack === null) return ['没有整页或栈'];
        const bars = [...stack.children].map((bar) => bar.getBoundingClientRect());
        if (bars.length === 0) return ['栈里没有提示条'];
        /** 按钮在各层滚动区、窗口里露出来的那块；整块滚到区外时是 null。 */
        const shown = (element: Element) => {
          const r = element.getBoundingClientRect();
          let left = r.left;
          let top = r.top;
          let right = r.right;
          let bottom = r.bottom;
          for (let up = element.parentElement; up !== null; up = up.parentElement) {
            const style = getComputedStyle(up);
            if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            const clip = up.getBoundingClientRect();
            left = Math.max(left, clip.left + up.clientLeft);
            top = Math.max(top, clip.top + up.clientTop);
            right = Math.min(right, clip.left + up.clientLeft + up.clientWidth);
            bottom = Math.min(bottom, clip.top + up.clientTop + up.clientHeight);
          }
          right = Math.min(right, window.innerWidth);
          bottom = Math.min(bottom, window.innerHeight);
          return right - left < 1 || bottom - top < 1 ? null : { left, top, right, bottom };
        };
        return [...root.querySelectorAll('button')]
          .filter((button) => button.getClientRects().length > 0)
          .flatMap((button) => {
            const r = shown(button);
            if (r === null) return [];
            const covered = bars.some(
              (b) => r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom,
            );
            const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            const reachable = hit !== null && button.contains(hit);
            if (!covered && reachable) return [];
            return [
              `${button.getAttribute('aria-label') ?? button.textContent ?? ''}：${covered ? '和提示条叠' : '点不到'}`,
            ];
          });
      }, pageSelector),
    )
    .toEqual([]);
  if (added > 0) {
    await page.evaluate(() => {
      for (const bar of document.querySelectorAll('[data-e2e-fake="1"]')) bar.remove();
    });
  }
}
