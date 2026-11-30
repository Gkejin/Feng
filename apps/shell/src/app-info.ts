export interface AppInfo {
  readonly title: string;
}

export function getAppInfo(): AppInfo {
  return { title: '风' };
}
