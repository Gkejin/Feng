import { describe, expect, it } from 'vitest';
import { getAppInfo } from './app-info';

describe('getAppInfo', () => {
  it('窗口标题是风', () => {
    expect(getAppInfo().title).toBe('风');
  });
});
