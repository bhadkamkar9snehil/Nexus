type Device = Record<string, any>;
export const deviceQuestion: (args: { action?: string; name?: string }) => string | undefined;
export function offered(device: Device, nexus?: string | null, card?: string[], asleep?: boolean): string[];
export function wakeTargets(cards: string[], here?: string[]): [string, string][];
export function wakePacket(card: string): Buffer;
export function broadcasts(interfaces?: object): string[];
export function withNexus(root: string, devices: Device[]): Promise<Device[]>;
export function deviceAction(root: string, args: Record<string, unknown>, options?: Record<string, unknown>): Promise<any>;
export function sendUpload(stream: AsyncIterable<Uint8Array>, target: { name: string | null; file: string | null }, options?: Record<string, unknown>): Promise<any>;
