import {useState} from 'react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {State} from './widgets';
import {api,usePoll} from './mail';
type App={id:string;name:string;installed:boolean;connected:boolean};
/** The apps with agents on this computer. One click gives an app every Nexus tool. */
export function ConnectApps(){
 const [apps,Apps]=useState<App[]|null>(null),[busy,Busy]=useState(''),[note,Note]=useState<{text:string;bad?:boolean}|null>(null),[asked,Asked]=useState(0);
 usePoll('/api/apps',60000,r=>Apps(r.apps),undefined,asked);
 const connect=async(app:App)=>{Busy(app.id);Note(null);try{Note({text:(await api('/api/apps',{id:app.id})).message});Asked(n=>n+1);}catch(e){Note({text:(e as Error).message,bad:true});}finally{Busy('');}};
 return <Panel title="Apps that use Nexus" pad="none"><ul className="dv-rows dv-apps">{apps?.map(a=><li key={a.id}><div><b>{a.name}</b><span className="nw-spacer"/>{a.connected?<State value="passed" label="Connected"/>:!a.installed&&<span className="nw-muted">Not installed</span>}{a.installed&&<Button size="sm" variant={a.connected?'ghost':'default'} disabled={!!busy} onClick={()=>void connect(a)}>{busy===a.id?'Connecting…':a.connected?'Connect again':'Connect'}</Button>}</div></li>)}{!apps&&<li className="nx-empty">Loading…</li>}</ul>
  {note&&<p role="status" className={note.bad?'nx-foot text-destructive':'nx-foot'}>{note.text}</p>}</Panel>;
}
