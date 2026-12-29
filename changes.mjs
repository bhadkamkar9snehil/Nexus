// Tells open windows when something they show has changed, so a page reads then instead of asking every few seconds.
import { watch } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { peersFolder, runsFile } from './data-folder.mjs';
import { watchFolder } from './coordination-lock.mjs';

const listeners = new Set();
/** For changes that are in no file, such as a computer that goes offline. */
export function announceChange(what = {}) { for (const listener of listeners) listener(what); }
/** Calls `tell({})` after a change, and `tell({calls:true})` when only the recorded calls grew. Watches nothing once stopped. */
export function followChanges(root, tell) {
  const log = runsFile(root);
  let calls, watcher;
  try {
    watcher = watch(dirname(log), { persistent: false }, (_, name) => {
      if (name === basename(log)) calls ??= setTimeout(() => { calls = undefined; tell({ calls: true }); }, 1000);
    });
    watcher.on('error', () => watcher.close());
  } catch { /* the pages still look every half minute */ }
  const stops = [peersFolder(root), join(peersFolder(root), 'fleet-jobs')].map(folder => watchFolder(folder, () => tell({})));
  listeners.add(tell);
  return () => { listeners.delete(tell); clearTimeout(calls); watcher?.close(); for (const stop of stops) stop?.(); };
}
/** One long answer that carries a line for every change (server-sent events). */
export function sendChanges(root, req, res, headers) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', ...headers });
  res.write('retry: 2000\n\n');
  const stop = followChanges(root, what => res.write('data: ' + (what.calls ? 'calls' : 'all') + '\n\n'));
  res.once('close', stop);
}
