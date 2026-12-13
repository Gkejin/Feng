export const MAGPIE_PROBE_CACHE_MS: number;
export function magpieAddressIn(text: unknown): string;
export function magpieEndpoint(address: unknown): {
  readonly host: string;
  readonly port: number;
} | null;
export function probeMagpie(
  address: unknown,
  options?: {
    readonly connect?: (endpoint: {
      readonly host: string;
      readonly port: number;
    }) => Promise<boolean>;
    readonly now?: () => number;
  },
): Promise<boolean>;
export function resetMagpieProbe(): void;
