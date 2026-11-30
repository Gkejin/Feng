export interface DispatchPluginResources {
  readonly pluginDir: string;
  readonly dataDir?: string;
}

export default function apply(
  ctx: Record<string, unknown>,
  resources: DispatchPluginResources,
): Promise<void>;
