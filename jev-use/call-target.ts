/** What a call was about, for the owner's own record: a file, address, label, agent or program name. Never text, code, queries or web parameters. */
const KEYS = ['destination', 'destination_path', 'output_path', 'path', 'file_path', 'root', 'directory', 'source', 'source_path', 'label', 'to', 'agent', 'host', 'application', 'app', 'expected_name', 'name', 'language'];
const plain = (value: unknown) => typeof value === 'string' && value.trim() ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 260) : undefined;
/** The program a command line starts, without anything it was given. */
const program = (command: string) => /^\s*(?:&\s*)?(?:"([^"]+)"|'([^']+)'|([^\s"'|;&=]+)(?=\s|$))/.exec(command)?.slice(1).find(Boolean)?.split(/[\\/]/).pop();
const site = (value: string) => { try { const url = new URL(value); return url.host + url.pathname; } catch { return undefined; } };

export function callTarget(args: Record<string, unknown> = {}): string | undefined {
  if (typeof args.url === 'string') return plain(site(args.url));
  for (const key of KEYS) { const found = plain(args[key]); if (found) return found.includes('://') ? plain(site(found)) : found; }
  for (const key of ['paths', 'files', 'edits']) if (Array.isArray(args[key]) && args[key].length) {
    const first = args[key][0], found = plain(typeof first === 'object' && first ? (first as Record<string, unknown>).path : first);
    if (found) return args[key].length > 1 ? `${found} and ${args[key].length - 1} more` : found;
  }
  return typeof args.command === 'string' ? plain(program(args.command)) : undefined;
}
