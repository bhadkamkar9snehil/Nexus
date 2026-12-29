import type { ToolDefinition } from './tool-registry.js';
export const LIST_DEVICES: ToolDefinition;
export function ownDevices(root: string): string[];
export function withDevice(tool: ToolDefinition): ToolDefinition;
export function listDevices(root: string): Promise<object>;
export function callDevice(root: string, device: unknown, name: string, args: Record<string, unknown>): Promise<object | undefined>;
export function deviceSkills(root: string, device: string, method: string, params: object): Promise<any>;
