export const RENAMED: Record<string, string>;
export const SERVERS: Record<'shared_jev' | 'shared_cua', string>;
export function currentName(name: string): string;
export function oldName(name: string): string | undefined;
export function currentRules(text: string): string;
