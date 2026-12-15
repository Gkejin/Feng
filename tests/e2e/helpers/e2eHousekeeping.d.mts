export interface ElectronProcess {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly path: string;
  readonly commandLine: string;
}
export function isOrphanElectron(proc: Partial<ElectronProcess>): boolean;
export function listElectronProcesses(): ElectronProcess[];
export function orphanRoots(processes: readonly ElectronProcess[]): ElectronProcess[];
export function killOrphanElectrons(deps?: {
  list?: () => ElectronProcess[];
  kill?: (pid: number) => void;
  freemem?: () => number;
}): { killed: ElectronProcess[]; freeBytes: number };
export function misplacedRunData(dataRoot: string): string[];
export function misplacedRunDataMessage(names: readonly string[]): string;
