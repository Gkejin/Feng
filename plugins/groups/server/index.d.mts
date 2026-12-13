export interface GroupsPluginResources {
  readonly pluginDir?: string;
  readonly dataDir?: string;
}

export default function apply(
  ctx: Record<string, unknown>,
  resources: GroupsPluginResources,
): Promise<(() => void) | void>;
