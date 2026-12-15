/** 哪个成员插件管哪几位成员。 */
export declare const MEMBER_PLUGINS: Readonly<Record<string, readonly string[]>>;
/** 关掉的这些插件管的成员编号。 */
export declare function membersOfDisabledPlugins(disabledPluginIds: unknown): string[];
