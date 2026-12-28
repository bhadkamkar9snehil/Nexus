export const events: { id: string; at: number; kind: string; project: string; title: string }[];
export const webhookPort: number;
export function webhookSecret(root: string): Promise<string>;
export function summarize(kind: string, body: any): { project: string; title: string; tag?: string; iid?: number|null; action?: string; labels?: string[]; pipelineId?: number|null; sha?: string|null; status?: string; jobs?: {id:number|null;name:string;status:string;stage:string}[] };
export function startWebhook(root: string, options?: { port?: number; host?: string; onRelayPort?: (port: number) => void }): Promise<import("node:http").Server>;
