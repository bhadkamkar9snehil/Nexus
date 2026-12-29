type Listener=(e:{data:any})=>void;
type Host={postMessage:(m:unknown)=>void;addEventListener:(t:'message',f:Listener)=>void;removeEventListener:(t:'message',f:Listener)=>void};
/** The Nexus app around this page. Undefined in a plain browser. */
export const host=():Host|undefined=>(window as any).chrome?.webview;
export type KeyInfo={root:string;keySaved:boolean;tools:string[];keys:string[];mapping:Record<string,string>};
export type Reply={ok:boolean;message?:string;info?:KeyInfo;[k:string]:any};
let seq=0;
export const call=(msg:Record<string,unknown>,timeout=300000):Promise<Reply>=>new Promise(resolve=>{
 const h=host();if(!h){resolve({ok:false,message:'This needs the Nexus app.'});return;}
 const id=++seq,done:Listener=e=>{if(e.data?.id!==id)return;h.removeEventListener('message',done);clearTimeout(t);resolve(e.data);};
 const t=setTimeout(()=>{h.removeEventListener('message',done);resolve({ok:false,message:'The Nexus app did not respond.'});},timeout);
 h.addEventListener('message',done);h.postMessage({...msg,id});
});
