export declare const TRAY_SCALES: readonly (readonly [number, string])[];
export declare const APP_SIZES: readonly number[];
/** 把 tray.ico、app.ico、app-256.png 写进目录，不传就写 apps/shell/assets/icons/。 */
export declare function buildIcons(dir?: string): void;
/** 按尺寸渲染一张图，返回 RGBA 字节，按行从上到下。 */
export declare function render(size: number): Uint8Array;
export declare function encodePng(width: number, rgba: Uint8Array, height?: number): Buffer;
