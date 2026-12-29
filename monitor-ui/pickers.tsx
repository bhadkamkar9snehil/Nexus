import {useState} from 'react';
import {cn} from './utils';

/** One choice from a short list; replaces a select or free text. */
export function Segmented<T extends string>({value,onChange,options,label,disabled}:{value:T;onChange:(v:T)=>void;options:{value:T;label:string;hint?:string}[];label:string;disabled?:boolean}){
 return <div role="radiogroup" aria-label={label} className="nx-seg">{options.map(o=><button key={o.value} type="button" role="radio" aria-checked={value===o.value} disabled={disabled} title={o.hint} onClick={()=>onChange(o.value)}>{o.label}</button>)}</div>;
}

/** Several choices from known options; a new value can be typed only when allowNew is set. */
export function ChipSet({label,value,options,onChange,allowNew}:{label:string;value:string[];options:string[];onChange:(v:string[])=>void;allowNew?:string}){
 const [adding,Adding]=useState(false),[draft,Draft]=useState('');
 const all=[...new Set([...options,...value])];
 const toggle=(o:string)=>onChange(value.includes(o)?value.filter(v=>v!==o):[...value,o]);
 const commit=()=>{const v=draft.trim();if(v&&!value.includes(v))onChange([...value,v]);Draft('');Adding(false)};
 return <div role="group" aria-label={label} className="nx-chips">{all.map(o=><button key={o} type="button" aria-pressed={value.includes(o)} onClick={()=>toggle(o)}>{o}</button>)}
  {allowNew&&(adding?<input autoFocus aria-label={allowNew} placeholder={allowNew} value={draft} maxLength={40} onChange={e=>Draft(e.target.value)} onBlur={commit} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();commit()}if(e.key==='Escape'){Draft('');Adding(false)}}}/>:<button type="button" className="nx-chip-add" onClick={()=>Adding(true)}>+ {allowNew}</button>)}
  {!all.length&&!allowNew&&<span className="nw-muted">None available</span>}</div>;
}

/** Boolean setting as a labelled switch. */
export function Toggle({checked,onChange,label,hint,disabled}:{checked:boolean;onChange:(v:boolean)=>void;label:string;hint?:string;disabled?:boolean}){
 return <button type="button" role="switch" aria-checked={checked} disabled={disabled} className="nx-toggle" onClick={()=>onChange(!checked)}><span className="nx-toggle-track" aria-hidden><span/></span><span><strong>{label}</strong>{hint&&<small>{hint}</small>}</span></button>;
}

/** Label above a control; shared by Fleet and Automation forms. */
/** A label over one text box, select or date. Labeled is the same for a group of buttons. */
export const Field=({label,children}:{label:string;children:React.ReactNode})=><label className="nx-field"><span className="nx-label">{label}</span>{children}</label>;
export const Labeled=({label,children,className}:{label:string;children:React.ReactNode;className?:string})=><div className={cn('nx-field',className)}><span className="nx-label">{label}</span>{children}</div>;
