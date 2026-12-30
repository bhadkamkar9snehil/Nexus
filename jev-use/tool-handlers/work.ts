import {changeFiles,type ChangeOptions} from '../change-files.js';
import {findSession,type SessionOptions} from '../find-session.js';
import {runSql,type SqlOptions} from '../run-sql.js';
import {showToUser,type ShowOptions} from '../show-to-user.js';
import {waitFor,type WaitOptions} from '../wait-for.js';
import type {ToolRegistry} from '../tool-registry.js';
import type {ToolInvocation} from '../tool-context.js';

/** Takes only the named arguments, so options meant for tests cannot come from a call. */
const pick=(args:Record<string,any>,names:string)=>Object.fromEntries(names.split(' ').filter(name=>args[name]!==undefined).map(name=>[name,args[name]]));
export function registerWorkTools(registry:ToolRegistry<ToolInvocation>) {
  registry.bind('run_sql',async({args,root})=>JSON.stringify(await runSql(pick(args,'connection save_connection database sql path definition values write dry_run transaction compare max_rows timeout_s save_to') as SqlOptions,root)));
  registry.bind('wait_for',async({args,root})=>JSON.stringify(await waitFor(pick(args,'kind target state text seen connection database timeout_ms') as WaitOptions,root)));
  registry.bind('find_session',async({args})=>JSON.stringify(await findSession(pick(args,'query session_id app folder since until limit') as SessionOptions)));
  registry.bind('change_files',async({args,client})=>JSON.stringify(await changeFiles(pick(args,'edits check preview allow_broken undo show') as ChangeOptions,client)));
  registry.bind('show_to_user',async({args})=>JSON.stringify(await showToUser(pick(args,'path text title extension line') as ShowOptions)));
}
