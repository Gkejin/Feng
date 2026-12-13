export const SLOT_KINDS = ['sidebar.panel', 'settings.section', 'chat.card'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

export const SLOT_DECLARED_EVENT = 'slot/declared';
export const SETTINGS_DECLARED_EVENT = 'settings/declared';

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const SETTINGS_ID_PATTERN = /^[A-Za-z0-9_.-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一个落点面板的声明：前端是独立 origin 的 iframe，宿主只认这份数据，不 import 插件组件。 */
export interface IframePanelDeclaration {
  readonly id: string;
  readonly pluginId: string;
  readonly slot: SlotKind;
  readonly title: string;
  readonly a11yTitle: string;
  readonly url: string;
  readonly maxHeight: number;
  readonly order: number;
}

export interface SettingsDeclaration {
  readonly id: string;
  readonly group: string;
  readonly schema: Record<string, unknown>;
  readonly aliases: readonly string[];
  readonly description: string;
  readonly requiresRestart?: boolean;
  readonly dangerous?: boolean;
  readonly cannotOverride?: boolean;
}

export interface SettingsIndexEntry {
  readonly id: string;
  readonly route: string;
}

export interface SettingsDeclarationsView {
  readonly groups: readonly SettingsDeclaration[];
  readonly index: readonly SettingsIndexEntry[];
}

export interface SlotDeclaredEvent {
  readonly type: typeof SLOT_DECLARED_EVENT;
  readonly pluginId: string;
  readonly declaration: IframePanelDeclaration;
}

export function parseIframePanelDeclaration(value: unknown): IframePanelDeclaration | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, pluginId, slot, title, a11yTitle, url, maxHeight, order } = value;
  if (
    typeof id !== 'string' ||
    !ID_PATTERN.test(id) ||
    typeof pluginId !== 'string' ||
    !ID_PATTERN.test(pluginId) ||
    !SLOT_KINDS.includes(slot as SlotKind) ||
    typeof title !== 'string' ||
    title === '' ||
    a11yTitle !== title ||
    typeof url !== 'string' ||
    typeof maxHeight !== 'number' ||
    !Number.isFinite(maxHeight) ||
    maxHeight <= 0 ||
    typeof order !== 'number' ||
    !Number.isFinite(order)
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'plugin:' ||
    parsed.host !== pluginId ||
    !parsed.pathname.startsWith('/client/') ||
    parsed.pathname === '/client/'
  ) {
    return null;
  }
  return {
    id,
    pluginId,
    slot: slot as SlotKind,
    title,
    a11yTitle,
    url,
    maxHeight,
    order,
  };
}

export function parseIframePanelDeclarations(
  value: unknown,
): readonly IframePanelDeclaration[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const parsed = value.map((entry) => parseIframePanelDeclaration(entry));
  if (parsed.some((entry) => entry === null)) {
    return null;
  }
  const declarations = parsed as readonly IframePanelDeclaration[];
  const ids = new Set(declarations.map((entry) => entry.id));
  if (ids.size !== declarations.length) {
    return null;
  }
  return [...declarations].sort((left, right) => left.order - right.order);
}

export function parseSettingsDeclaration(value: unknown): SettingsDeclaration | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, group, schema, aliases, description } = value;
  if (
    typeof id !== 'string' ||
    !ID_PATTERN.test(id) ||
    typeof group !== 'string' ||
    group === '' ||
    !isRecord(schema) ||
    !Array.isArray(aliases) ||
    aliases.length < 3 ||
    aliases.some((alias) => typeof alias !== 'string') ||
    typeof description !== 'string' ||
    description.length > 20
  ) {
    return null;
  }
  return {
    id,
    group,
    schema,
    aliases: aliases as readonly string[],
    description,
    ...(typeof value['requiresRestart'] === 'boolean'
      ? { requiresRestart: value['requiresRestart'] }
      : {}),
    ...(typeof value['dangerous'] === 'boolean' ? { dangerous: value['dangerous'] } : {}),
    ...(typeof value['cannotOverride'] === 'boolean'
      ? { cannotOverride: value['cannotOverride'] }
      : {}),
  };
}

export function parseSettingsIndexEntry(value: unknown): SettingsIndexEntry | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, route } = value;
  if (typeof id !== 'string' || !SETTINGS_ID_PATTERN.test(id) || typeof route !== 'string') {
    return null;
  }
  if (!/^#\/settings\/[\w.-]+$/.test(route)) {
    return null;
  }
  return { id, route };
}

export function parseSettingsDeclarations(value: unknown): readonly SettingsDeclaration[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const declarations = value.map((entry: unknown) => parseSettingsDeclaration(entry));
  if (declarations.some((entry) => entry === null)) {
    return null;
  }
  const parsed = declarations as readonly SettingsDeclaration[];
  const ids = new Set(parsed.map((entry) => entry.id));
  return ids.size === parsed.length ? parsed : null;
}

export function parseSettingsIndex(value: unknown): readonly SettingsIndexEntry[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries = value.map((entry: unknown) => parseSettingsIndexEntry(entry));
  if (entries.some((entry) => entry === null)) {
    return null;
  }
  const parsed = entries as readonly SettingsIndexEntry[];
  const ids = new Set(parsed.map((entry) => entry.id));
  return ids.size === parsed.length ? parsed : null;
}

export function isSettingsDeclarationsView(value: unknown): value is SettingsDeclarationsView {
  if (!isRecord(value)) {
    return false;
  }
  const groups = parseSettingsDeclarations(value['groups']);
  const index = parseSettingsIndex(value['index']);
  return groups !== null && index !== null;
}

export function parseSlotDeclaredEvent(value: unknown): SlotDeclaredEvent | null {
  if (!isRecord(value) || value['type'] !== SLOT_DECLARED_EVENT) {
    return null;
  }
  const declaration = parseIframePanelDeclaration(value['declaration']);
  if (declaration === null || typeof value['pluginId'] !== 'string') {
    return null;
  }
  return { type: SLOT_DECLARED_EVENT, pluginId: value['pluginId'], declaration };
}
