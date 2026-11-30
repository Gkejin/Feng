export function normalizePaths(paths: unknown): string[];
export function normalizeCommand(command: unknown): string;
export function normalizeWorkCopy(workCopy: unknown): string;
export function computeCommandHash(request: unknown): string;
export function verifyBinding(request: unknown, expectedHash: unknown): boolean;
