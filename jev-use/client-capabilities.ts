const KEY = 'io.modelcontextprotocol/clientCapabilities';
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
/** What the client of this request can do: said in every request since 2026-07-28, before that once when it connected. */
export function clientCapabilities(server: { getClientCapabilities(): unknown }, envelope: unknown, meta?: unknown): Record<string, any> {
  for (const source of [meta, envelope]) if (record(source) && record(source[KEY])) return source[KEY];
  if (record(envelope) && record(envelope.clientCapabilities)) return envelope.clientCapabilities;
  const connected = server.getClientCapabilities();
  return record(connected) ? connected : {};
}
