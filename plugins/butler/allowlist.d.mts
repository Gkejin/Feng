/**
 * 管家能力清单与确认卡的运行时实现见 allowlist.mjs。
 * 方案里写的是 allowlist.ts；仓库插件统一用免编译 ESM，照仓库用 .mjs + .d.mts。
 */

export type ButlerAccess = 'read' | 'write';
export type ButlerTouchKind =
  | 'settingKey'
  | 'settingKeyGroup'
  | 'pluginSetting'
  | 'pluginSettingGroup'
  | 'settingFile'
  | 'directory'
  | 'pluginDirectory'
  | 'pluginManifest'
  | 'pluginManifestGroup';

export interface ButlerTouch {
  readonly kind: ButlerTouchKind;
  readonly value: string;
}

export interface ButlerTool {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly access: ButlerAccess;
  readonly requiresConfirmation: boolean;
  readonly touch: readonly ButlerTouch[];
}

export interface ButleConfirmationSetting {
  readonly key: string;
  readonly label: string;
  readonly oldValue: unknown;
  readonly newValue: unknown;
  readonly oldValueText: string;
  readonly newValueText: string;
}

export interface ButlerConfirmation {
  readonly ok: true;
  readonly toolId: string;
  readonly confirmationRequired: true;
  readonly summary: string;
  readonly settings: readonly ButleConfirmationSetting[];
  readonly paths: readonly string[];
  readonly pluginId?: string;
  readonly enabled?: boolean;
}

export interface ButlerConfirmationRejection {
  readonly ok: false;
  readonly reason: string;
}

export type ButlerConfirmationResult = ButlerConfirmation | ButlerConfirmationRejection;

export interface ButlerAllowlistService {
  list(): readonly ButlerTool[];
  planConfirmation(toolId: unknown, params?: unknown): ButlerConfirmationResult;
}

export declare const BUTLER_TOOL_COUNT: 6;
export declare const ALLOWLIST_RE: RegExp;
export declare const SETTINGS_DB_PATH: string;
export declare const DISABLED_PLUGINS_SETTING_KEY: string;
export declare const LOG_DIR: string;
export declare const ACP_TRAFFIC_DIR: string;
export declare const PLUGINS_DIR: string;
export declare const ALLOWED_SETTING_KEYS: readonly string[];
export declare const ALLOWED_PLUGIN_IDS: readonly string[];
export declare const PROTECTED_PLUGIN_IDS: readonly string[];
export declare function normalizeDisabledPluginIds(value: unknown): string[];
export declare const BUTLER_ALLOWLIST: readonly ButlerTool[];
export declare function planConfirmation(
  toolId: unknown,
  params?: unknown,
): ButlerConfirmationResult;
export declare const BUTLER_ALLOWLIST_SERVICE: ButlerAllowlistService;
