import { describe, expect, it } from 'vitest';
import { shortPath } from './EnvSection';

describe('右栏环境组的路径', () => {
  it('两层以内原样写，长的只留最后两层', () => {
    expect(shortPath('D:/work')).toBe('D:/work');
    expect(shortPath('/tmp')).toBe('/tmp');
    expect(shortPath('D:/repo/open-source/feng/apps/ui/src/components')).toBe('…/src/components');
  });

  it('反斜杠的路径也认，末尾多一道斜杠不算一层', () => {
    expect(shortPath('C:\\work')).toBe('C:\\work');
    expect(shortPath('C:\\work\\copy\\build')).toBe('…/copy/build');
    expect(shortPath('C:\\work\\copy\\build\\')).toBe('…/copy/build');
  });
});
