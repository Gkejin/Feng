export interface MemberRegistryPluginContext {
  on(event: string, listener: (payload: Record<string, unknown>) => void): unknown;
  emit(event: string, payload: Record<string, unknown>): void;
}

export interface MemberRegistryPluginResources {
  provide(name: string, value: unknown): { dispose(): void };
  readonly exec?: unknown;
}

/** 报出去的名单：只给测试用的假成员只在端到端换假成员（FENG_E2E_FAKE_MEMBERS=1）时才报。 */
export function visibleMembers(
  registry?: {
    list(): readonly { readonly id: string; readonly label: string }[];
    get(id: string): { readonly testOnly?: boolean } | null;
  },
  env?: Readonly<Record<string, string | undefined>>,
): { readonly id: string; readonly label: string }[];

export interface RegistrationVerdict {
  readonly ok: boolean;
  readonly reason: string;
}

/** 校验经消息登记的自定义成员：内置 id、command/args 类型不对都退回并写清原因。 */
export function validateRegistration(memberId: unknown, definition: unknown): RegistrationVerdict;

/** 校验经消息撤销的成员：编号非空、不是内置成员才放行。 */
export function validateUnregistration(memberId: unknown): RegistrationVerdict;

export default function apply(
  ctx: MemberRegistryPluginContext,
  resources: MemberRegistryPluginResources,
): Promise<() => void>;
