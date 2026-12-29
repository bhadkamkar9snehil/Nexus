import {ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {apiUrl,seconds} from './data';
import {State} from './widgets';
/** Listing sessions is slow, so this is shown only while its section is open. */
export function Sessions() {
 const [sessions,SetSessions]=useState<{session_id:string;pid:number|null;shell:string;state:string;started_at:number;ended_at:number|null;exit_code:number|null}[]|null>(null),[sessionError,SetSessionError]=useState(false);
 useEffect(()=>{let stopped=false;let timer:ReturnType<typeof setTimeout>;const refresh=async()=>{try{const r=await fetch(apiUrl('/sessions'));if(!r.ok)throw new Error();const data=await r.json();if(!stopped){SetSessions(data.sessions);SetSessionError(false);}}catch{if(!stopped)SetSessionError(true);}if(!stopped)timer=setTimeout(refresh,10000);};refresh();return()=>{stopped=true;clearTimeout(timer);};},[]);
 return <>{sessionError?<p role="alert" className="text-destructive">Terminal sessions unavailable.</p>:sessions===null?<p>Checking sessions…</p>:sessions.length===0?<p>No terminal sessions.</p>:<ScrollRegion aria-label="Terminal sessions"><table className="w-full text-left text-xs"><thead><tr>{['Session','PID','Shell','State','Duration','Exit code'].map(v=><th key={v}>{v}</th>)}</tr></thead><tbody>{sessions.map(s=><tr key={s.session_id}><td>{s.session_id.slice(0,8)}</td><td>{s.pid??'—'}</td><td>{s.shell}</td><td><State value={s.state}/></td><td>{seconds(Math.max(0,(s.ended_at??Date.now())-s.started_at))}</td><td>{s.exit_code??'—'}</td></tr>)}</tbody></table></ScrollRegion>}</>;
}
