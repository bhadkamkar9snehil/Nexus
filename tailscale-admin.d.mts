export const ADMIN_KEY: string;
export function adminQuestion(args: Record<string, any>): string | undefined;
export function admin(args: Record<string, any>, options?: { fetcher?: typeof fetch; has?: () => boolean; read?: () => string | undefined }): Promise<any>;
