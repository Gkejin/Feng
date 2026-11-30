import {
  FENG_MODEL_LAUNCH_PATH,
  FENG_MODEL_LAUNCH_ROLES,
  FENG_MODEL_LAUNCH_SETTING_KEYS,
  MODEL_SERVICES_SETTING_KEY,
  TOKEN_HEADER,
  fengModelLaunchOf,
  parseModelServices,
  resolveModelChoice,
  type ButlerSecretRefRequest,
  type ButlerSecretRevealResult,
  type FengModelLaunch,
  type FengModelLaunchRole,
} from '@feng/contracts';

export interface FengModelLaunchSyncDeps {
  getSettings(): Promise<{ readonly values: Readonly<Record<string, unknown>> }>;
  secretReveal(request: ButlerSecretRefRequest): Promise<ButlerSecretRevealResult>;
  readonly fetch: typeof fetch;
  readonly port: number;
  readonly token: string;
  readonly timeoutMs?: number;
}

/** set：推上去了；cleared：没选或密钥用不了，已清掉，风走默认；failed：基座没收下。 */
export type FengModelLaunchSyncOutcome = 'set' | 'cleared' | 'failed';

/**
 * 按设置算出这一位要交给风的模型（风这个成员、当管家）；
 * 没选、服务关了、模型不在清单里或密钥解不开，都是 null。
 */
export async function resolveFengModelLaunch(
  deps: Pick<FengModelLaunchSyncDeps, 'getSettings' | 'secretReveal'>,
  role: FengModelLaunchRole = 'feng',
): Promise<FengModelLaunch | null> {
  const { values } = await deps.getSettings();
  const { services } = parseModelServices(values[MODEL_SERVICES_SETTING_KEY]);
  const chosen = resolveModelChoice(services, values[FENG_MODEL_LAUNCH_SETTING_KEYS[role]]);
  if (chosen === null) return null;
  const revealed = await deps.secretReveal({ secretRef: chosen.service.secretRef });
  return revealed.ok ? fengModelLaunchOf(chosen.service, chosen.model, revealed.plaintext) : null;
}

async function syncRole(
  deps: FengModelLaunchSyncDeps,
  role: FengModelLaunchRole,
): Promise<FengModelLaunchSyncOutcome> {
  try {
    const launch = await resolveFengModelLaunch(deps, role);
    const response = await deps.fetch(
      `http://127.0.0.1:${deps.port}${FENG_MODEL_LAUNCH_PATH}?role=${role}`,
      {
        method: launch === null ? 'DELETE' : 'PUT',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: deps.token },
        ...(launch === null ? {} : { body: JSON.stringify(launch) }),
        signal: AbortSignal.timeout(deps.timeoutMs ?? 3000),
      },
    );
    if (!response.ok) return 'failed';
    return launch === null ? 'cleared' : 'set';
  } catch {
    return 'failed';
  }
}

/**
 * 把风的模型启动配置推给基座（只放内存），风这个成员、当管家两位各推一份；算不出来就清掉，走默认。
 * 回风这个成员那一位的结果，管家那一位没推上也算 failed。失败只回类别，密钥不进返回值、日志和错误。
 */
export async function syncFengModelLaunch(
  deps: FengModelLaunchSyncDeps,
): Promise<FengModelLaunchSyncOutcome> {
  const outcomes = await Promise.all(FENG_MODEL_LAUNCH_ROLES.map((role) => syncRole(deps, role)));
  return outcomes.includes('failed') ? 'failed' : (outcomes[0] ?? 'failed');
}
