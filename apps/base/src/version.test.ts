import { describe, expect, it } from 'vitest';
import { BASE_VERSION } from './version';

describe('BASE_VERSION', () => {
  it('是非空的语义化版本号', () => {
    expect(BASE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
