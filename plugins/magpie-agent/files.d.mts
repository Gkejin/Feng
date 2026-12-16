export declare const MAGPIE_PLUGIN_DIR_NAME: 'Magpie插件';
export declare function magpieAgentPluginFiles(fengHome: string): Record<string, string>;
export interface MagpieAgentFs {
  mkdir(path: string, options?: { readonly recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  writeTextAtomic(path: string, text: string): Promise<void>;
}
export declare function ensureMagpieAgentPlugin(
  fs: MagpieAgentFs,
  fengHome: string,
): Promise<string>;
export declare const MAGPIE_FENG_API: 'openai-completions';
