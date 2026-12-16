/**
 * 当前打开的是哪张画布，以及画布里图片、视频怎么取：图片原件在画布文件夹的「素材/」里，
 * 界面拿不到本机路径，经后端 canvas.asset 读成 data URL；同一张只读一次，换画布清空。
 */
import type { PluginHost } from '@host';
import { createContext, useContext, useEffect, useState } from 'react';
import { ask } from './api';

export interface CanvasScope {
  readonly host: PluginHost;
  readonly name: string;
}

export const CanvasScopeContext = createContext<CanvasScope | null>(null);

export function useCanvasScope(): CanvasScope {
  const scope = useContext(CanvasScopeContext);
  if (scope === null) throw new Error('画布显示出错，关掉画布再打开');
  return scope;
}

type Asset = { readonly url: string } | { readonly error: string };

const cache = new Map<string, Promise<Asset>>();
let cacheOwner = '';

function load(scope: CanvasScope, path: string): Promise<Asset> {
  if (cacheOwner !== scope.name) {
    cache.clear();
    cacheOwner = scope.name;
  }
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  const pending = ask(scope.host, 'canvas.asset', { name: scope.name, path }).then(
    (reply): Asset => {
      if (!reply.ok) return { error: reply.error };
      const url = reply.fields['dataUrl'];
      return typeof url === 'string' &&
        (url.startsWith('data:image/') || url.startsWith('data:video/'))
        ? { url }
        : { error: '不支持这个素材的格式，图片转成 PNG、JPG 或 WebP，视频转成 MP4 或 WebM 再放' };
    },
  );
  cache.set(path, pending);
  // 没读到的不留在缓存里，下次打开再试。
  void pending.then((asset) => {
    if ('error' in asset) cache.delete(path);
  });
  return pending;
}

/** 取一张素材；读到前是 null。 */
export function useAsset(path: string): Asset | null {
  const scope = useCanvasScope();
  const [asset, setAsset] = useState<Asset | null>(null);
  useEffect(() => {
    let alive = true;
    setAsset(null);
    void load(scope, path).then((next) => {
      if (alive) setAsset(next);
    });
    return () => {
      alive = false;
    };
  }, [scope, path]);
  return asset;
}

/** 不在组件里时取一张素材（导出用）；读不到就抛错，错误里写原因。 */
export async function readAsset(scope: CanvasScope, path: string): Promise<string> {
  const asset = await load(scope, path);
  if ('error' in asset)
    throw new Error(`「${path}」打不开（${asset.error}），确认文件还在、没被别的程序占着`);
  return asset.url;
}
