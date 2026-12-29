import {Close,ScrollRegion} from './layout';
import {useEffect,useState} from 'react';
import {Panel} from './upstream/viz';
import {Button} from './upstream/button';
import {Run,Runtime,Tool,toolName,group,many,quantile,seconds,number} from './data';
import {api,useLastAnswers} from './mail';
const groups=['Browser','Desktop','Terminal','Search','Network','Agents','Decisions','Visual','Nexus'];
const valueName=(p:Tool['inputSchema']['properties'][string])=>p.enum?p.enum.join(', '):({string:'Text',integer:'Whole number',number:'Number',object:'Named values',array:'List',boolean:'Yes or no'} as Record<string,string>)[p.type??'']??'Value';
export function ToolsView({runs,runtime}:{runs:Run[];runtime:Runtime|null}){
 const [tools,Tools]=useState<Tool[]|null>(null),[error,ErrorText]=useState(''),[query,Query]=useState(''),[kind,Kind]=useState(''),[selected,Select]=useState('');
 useLastAnswers({'/tools':r=>Tools(r.tools)});
 useEffect(()=>{api('/tools').then(r=>Tools(r.tools)).catch(()=>ErrorText('The list of tools is not available right now.'));},[]);
 const visible=(tools??[]).filter(t=>(!kind||group(t.name)===kind)&&(t.name+' '+t.description+' '+(toolName(t.name))).toLowerCase().includes(query.toLowerCase()));
 const chosen=tools?.find(t=>t.name===selected),calls=(name:string)=>runs.filter(r=>r.tool===name),agents=runtime?.agents.filter(a=>a.registered).map(a=>a.name)??[];
 return <div className={chosen?'nx-split':'min-w-0'}>
  <section className="nexus-panel" aria-label="Tools">
   <div className="nx-toolbar"><input type="search" className="nx-input flex-1" aria-label="Search tools" placeholder={tools?'Search '+tools.length+' tools':'Search tools'} value={query} onChange={e=>Query(e.target.value)}/><select className="nx-input" aria-label="Kind" value={kind} onChange={e=>Kind(e.target.value)}><option value="">All kinds</option>{groups.map(g=><option key={g}>{g}</option>)}</select></div>
   <ScrollRegion primary aria-label="Tool list"><table className="w-full"><thead><tr><th>Tool</th><th>Kind</th><th className="num">Calls</th></tr></thead><tbody>{visible.map(t=><tr key={t.name} aria-selected={t.name===selected}><td><button className="nx-open" onClick={()=>Select(t.name)}>{toolName(t.name)}</button></td><td>{group(t.name)}</td><td className="num">{number(calls(t.name).length)}</td></tr>)}</tbody></table>
    {!visible.length&&<p className="nx-empty">{error||(tools?'No matching tools.':'Loading tools…')}</p>}</ScrollRegion>
   {agents.length>0&&<p className="nx-foot">Used by {agents.join(' and ')}</p>}
  </section>
  {chosen&&<ToolDetails tool={chosen} runs={calls(chosen.name)} close={()=>Select('')}/>}
 </div>;
}
function ToolDetails({tool,runs,close}:{tool:Tool;runs:Run[];close:()=>void}){
 const inputs=Object.entries(tool.inputSchema.properties),usual=quantile(runs.flatMap(r=>r.ms==null?[]:[r.ms]),.5);
 return <Panel title={toolName(tool.name)} meta={[tool.name,runs.length&&many(runs.length,'call'),usual!=null&&'usually '+seconds(usual)].filter(Boolean).join(' · ')} pad="none" actions={<Close onClick={close}/>}>
  <p className="nx-text">{tool.description}</p>
  {inputs.length>0&&<ScrollRegion aria-label="Inputs"><table className="w-full"><thead><tr><th>Input</th><th>Value</th></tr></thead><tbody>{inputs.map(([key,p])=><tr key={key}><td className="font-mono">{key}{!tool.inputSchema.required?.includes(key)&&<span className="nw-muted font-sans"> optional</span>}</td><td>{valueName(p)}</td></tr>)}</tbody></table></ScrollRegion>}
 </Panel>;
}
