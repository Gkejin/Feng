/**
 * 管家插件服务端骨架单测：只提供 allowlist 服务，不调模型、不存密钥。
 */
import { describe, expect, it } from 'vitest';

import { BUTLER_ALLOWLIST_SERVICE } from '../../plugins/butler/allowlist.mjs';

const serverUrl = new URL('../../plugins/butler/server/index.mjs', import.meta.url).href;
const { default: applyButler } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => unknown;
};

describe('butler/server 服务注册', () => {
  it('提供短名 allowlist，宿主加前缀后就是 butler:allowlist', async () => {
    const names: string[] = [];
    let provided: unknown = null;
    const resources = {
      provide(name: string, value: unknown) {
        names.push(name);
        provided = value;
        return { dispose: () => undefined };
      },
    };

    const dispose = await applyButler({}, resources);

    expect(names).toEqual(['allowlist']);
    expect(provided).toBe(BUTLER_ALLOWLIST_SERVICE);
    expect(typeof dispose).toBe('function');
  });

  it('没有 provide 能力时不抛错，返回可调用的 dispose', async () => {
    const dispose = await applyButler({}, {});

    expect(typeof dispose).toBe('function');
    (dispose as () => void)();
  });
});
