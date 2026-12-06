export interface DispatchPluginResources {
  readonly pluginDir: string;
  readonly dataDir?: string;
}

/** 这台会话在任务中心认什么角色：执行件、调度（指挥），或没角色。 */
export function taskMcpRoleOf(payload: unknown): 'executor' | 'scheduler' | '';

export default function apply(
  ctx: Record<string, unknown>,
  resources: DispatchPluginResources,
): Promise<void>;
