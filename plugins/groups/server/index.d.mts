export interface GroupsPluginResources {
  readonly pluginDir?: string;
  readonly dataDir?: string;
}

/** 群服务：重启后自动把「有排队、无人在回话」会话里排着的消息发出去（发不出去留队里）。 */
export default function apply(
  ctx: Record<string, unknown>,
  resources: GroupsPluginResources,
): Promise<(() => void) | void>;
