// Reads T-SQL far enough to split it at GO and to tell a script that only reads from one that can change something.

const quoteEnd = (sql: string, start: number, close: string) => {
  let end = start + 1;
  while (end < sql.length && (sql[end] !== close || sql[end + 1] === close)) end += sql[end] === close ? 2 : 1;
  return Math.min(end + 1, sql.length);
};
/** T-SQL comments nest. */
function commentEnd(sql: string, start: number) {
  let depth = 1, end = start + 2;
  while (end < sql.length && depth) {
    const two = sql.slice(end, end + 2), edge = two === '/*' ? 1 : two === '*/' ? -1 : 0;
    depth += edge;
    end += edge ? 2 : 1;
  }
  return Math.min(end, sql.length);
}
const lineEnd = (sql: string, start: number) => { const end = sql.indexOf('\n', start); return end < 0 ? sql.length : end; };

/** The same text with comments, strings and bracketed names blanked, so words inside them never count. Length and lines stay the same. */
export function maskSql(sql: string) {
  const out: string[] = [];
  let i = 0;
  const blank = (end: number, by = ' ') => { out.push(sql.slice(i, end).replace(/[^\r\n]/g, by)); i = end; };
  while (i < sql.length) {
    const two = sql.slice(i, i + 2), char = sql[i]!;
    if (two === '--') blank(lineEnd(sql, i));
    else if (two === '/*') blank(commentEnd(sql, i));
    else if (char === "'" || char === '"') blank(quoteEnd(sql, i, char));
    else if (char === '[') blank(quoteEnd(sql, i, ']'), 'x'); // [#t] becomes a plain name, so it asks for write; #t does not
    else { out.push(char); i++; }
  }
  return out.join('');
}

export type Batch = { text: string; masked: string; line: number; times: number };
/** Batches between GO lines, each with the line it starts on in the script. */
export function splitBatches(sql: string): Batch[] {
  const text = sql.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), lines = text.split('\n'), masked = maskSql(text).split('\n'), batches: Batch[] = [];
  let start = 0;
  const add = (end: number, times: number) => {
    const body = masked.slice(start, end).join('\n');
    if (body.trim()) batches.push({ text: lines.slice(start, end).join('\n'), masked: body, line: start + 1, times });
    start = end + 1;
  };
  for (const [at, line] of masked.entries()) {
    const go = /^\s*GO(?:\s+(\d{1,4}))?\s*;?\s*$/i.exec(line);
    if (go) add(at, go[1] === undefined ? 1 : Number(go[1]));
  }
  add(lines.length, 1);
  return batches;
}

// All of these are reserved words, so outside brackets and strings they can only be the statement itself.
const CHANGES = /\b(?:UPDATE|DELETE|MERGE(?!\s+(?:JOIN|UNION))|TRUNCATE|ALTER|GRANT|REVOKE|DENY|BACKUP|RESTORE|KILL|SHUTDOWN|RECONFIGURE|DBCC|BULK|COMMIT|ROLLBACK|TRAN|TRANSACTION|CHECKPOINT|OPENROWSET|OPENQUERY|OPENDATASOURCE|WRITETEXT|UPDATETEXT|SETUSER|REVERT)\b/i;
const OTHER = /\b(?:(?:ENABLE|DISABLE)\s+TRIGGER|SEND\s+ON|RECEIVE|(?:BEGIN|END|MOVE|GET)\s+(?:DIALOG|CONVERSATION)|NEXT\s+VALUE\s+FOR|ADD\s+(?:COUNTER\s+)?SIGNATURE)\b/i;
// A procedure can be called without EXEC when it is the first thing in a batch, so a reading batch must start with one of these.
const START = /^[\s;(]*(?:SELECT|WITH|DECLARE|SET|IF|PRINT|USE|BEGIN|WHILE|INSERT|CREATE|DROP|WAITFOR|RAISERROR|THROW|RETURN|EXEC|EXECUTE|sp_help\w*)\b/i;
export const endsTransaction = (masked: string) => /\b(?:COMMIT|ROLLBACK)\b/i.test(masked);
/** Uses of temporary tables, table variables and the sp_help procedures. They change nothing that stays. */
const HARMLESS = /\bINSERT\s+(?:INTO\s+)?[#@]|\bINTO\s+[#@]|\b(?:CREATE|DROP)\s+TABLE\s+(?:IF\s+EXISTS\s+)?#|\b(?:EXEC|EXECUTE)\s+(?:sys\.)?sp_help(?:text|index|constraint)?\b/gi;
/** Why this batch may change something, or undefined when it only reads. */
export function changesData(masked: string): string | undefined {
  const found = (CHANGES.exec(masked) ?? OTHER.exec(masked))?.[0];
  if (found) return found.replace(/\s+/g, ' ').toUpperCase();
  if (!START.test(masked)) return 'a batch that starts with ' + (/[^\s;(]+/.exec(masked)?.[0].slice(0, 60) ?? 'nothing known');
  return /\b(?:INSERT|INTO|CREATE|DROP|EXEC|EXECUTE)\b/i.exec(masked.replace(HARMLESS, ' '))?.[0].toUpperCase();
}
