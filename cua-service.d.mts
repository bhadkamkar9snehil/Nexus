import type { Socket } from 'node:net';
export function driverSocket(socket: string): string;
export function holdCuaService(socket: string): Promise<Socket>;
export function startCuaService(options: { driver: string; socket: string; log?: (text: string) => void; unusedMs?: number }): Promise<{ stop(): void; running(): boolean }>;
