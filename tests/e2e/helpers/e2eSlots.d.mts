export declare const SLOT_ROOT_NAME: string;
export declare const SLOT_PARTS: Readonly<{
  data: string;
  startMenu: string;
  clean: string;
  dispatch: string;
  feng: string;
}>;
export declare function slotRoot(root?: string): string;
export declare function slotDir(worker: string | number, launch: number, root?: string): string;
export declare const SLOT_ALTERNATES: number;
export declare function claimSlotDir(
  worker: string | number,
  launch: number,
  options?: { pid?: number; isAlive?: (pid: number) => boolean; root?: string },
): string;
export declare function slotOfDataDir(dataDir: string | undefined, root?: string): string | null;
export declare function resetSlot(dir: string): string;
export declare const FIXTURE_ROOT_NAME: string;
export declare function fixedFixture(
  name: string,
  files: Readonly<Record<string, string>>,
  root?: string,
): string;
