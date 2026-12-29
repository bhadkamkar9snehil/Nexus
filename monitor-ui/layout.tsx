import {createContext,useContext,useState,type ComponentProps,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import {Button} from './upstream/button';
import {cn} from './utils';
type RegionProps=ComponentProps<'div'>&{primary?:boolean;fill?:boolean};
export function ScrollRegion({className,primary,fill,...props}:RegionProps){
 return <div role="region" tabIndex={0} {...props} className={cn('nexus-scroll',primary&&'nexus-scroll-main',fill&&'nexus-scroll-fill',className)}/>;
}
export function MetricStrip({className,...props}:ComponentProps<'div'>){
 return <div role="group" tabIndex={0} {...props} className={cn('nexus-kpis',className)}/>;
}
const Slot=createContext<HTMLElement|null>(null);
/** The page's own controls, shown at the right of the top bar. */
export function PageActions({children}:{children:ReactNode}){
 const slot=useContext(Slot);
 return slot&&createPortal(children,slot);
}
type FrameProps={title:string;tabs:[string,string][];tab:string;href:(tab:string)=>string;marks?:Record<string,ReactNode>;fill:boolean;children:ReactNode};
/** Every page: one top bar with the title, the tabs and the page's controls, then the content. */
export function PageFrame({title,tabs,tab,href,marks,fill,children}:FrameProps){
 const [slot,SetSlot]=useState<HTMLElement|null>(null);
 return <Slot.Provider value={slot}><div className={cn('nexus-page',fill&&'nexus-page-fill')}>
  <header className="nexus-page-head"><h1>{title}</h1>
   {tabs.length>0&&<nav aria-label={title+' sections'} className="nx-tabs">{tabs.map(([id,label])=><a key={id} href={href(id)} aria-current={tab===id?'page':undefined}>{label}{marks?.[id]}</a>)}</nav>}
   <div ref={SetSlot} className="nx-page-actions"/>
  </header>
  <div className="nexus-page-body">{children}</div>
 </div></Slot.Provider>;
}
type MoreProps={title:ReactNode;note?:ReactNode;open?:boolean;lazy?:boolean;children:ReactNode};
/** Settings and facts that most visits do not need, one click away. Lazy ones read their data only while open. */
export function More({title,note,open=false,lazy,children}:MoreProps){
 const [shown,Shown]=useState(open);
 return <details className="nx-more" open={shown} onToggle={e=>{e.stopPropagation();Shown(e.currentTarget.open);}}><summary>{title}{note!=null&&note!==''&&<span>{note}</span>}</summary>{(shown||!lazy)&&<div>{children}</div>}</details>;
}
/** The one way to close a details column or an open form. */
export const Close=({label='Close',onClick}:{label?:string;onClick:()=>void})=><Button size="icon-sm" variant="ghost" aria-label={label} title={label} onClick={onClick}><X/></Button>;
