export type ToolInvocation = {
  traceId?: string;
  client?: string;
  connection?: string;
  /** Set when this call waits for the end of a command beyond the usual limit. */
  wait?: import('./terminal-sessions.js').LongWait;
  spanId?: string;
  name: string;
  args: Record<string, any>;
  required: (key: string, maxLength?: number) => string;
  limit: number;
  goal: string;
  addUsage: (usage: unknown) => void;
  root: string;
  browserTask: (args: object, choice: 'chrome' | 'edge', addUsage: (usage: unknown) => void) => Promise<string>;
  desktopTask: (goal: string, app: string, expect: string, text: string | undefined, limit: number, addUsage: (usage: unknown) => void, windowId?: number, launchAumid?: string, save?: boolean) => Promise<string>;
};
