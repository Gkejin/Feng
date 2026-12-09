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
