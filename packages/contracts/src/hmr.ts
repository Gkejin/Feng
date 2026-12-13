export type PluginChangeKind = 'server' | 'client';

/** 热重载只按路径段判定，不猜文件内容：`server/` 算服务端，其余可展示目录算客户端。 */
export function pluginChangeKind(relativeFile: string): PluginChangeKind | null {
  const segments = relativeFile.split('/');
  if (segments.length < 2) {
    return null;
  }
  const first = segments[0];
  const second = segments[1];
  if (first === 'server' || first === 'client') {
    return first;
  }
  if (first === 'dist' && (second === 'server' || second === 'client')) {
    return second;
  }
  return null;
}

export function isServerPluginFile(relativeFile: string): boolean {
  return pluginChangeKind(relativeFile) === 'server';
}

export function isClientPluginFile(relativeFile: string): boolean {
  return pluginChangeKind(relativeFile) === 'client';
}
