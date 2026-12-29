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
type Tab={id:string;label:string;badge?:{text:string;label:string};hint:string;warm:()=>void};
type FrameProps={tabs:Tab[];tab:string;views:ReactNode;fill:boolean;children:ReactNode};
/** The window: one bar with the tabs, the views of the open tab and its controls, then the content. */
export function PageFrame({tabs,tab,views,fill,children}:FrameProps){
 const [slot,SetSlot]=useState<HTMLElement|null>(null);
 return <Slot.Provider value={slot}><div className={cn('nexus-page',fill&&'nexus-page-fill')}>
  <header className="nexus-page-head"><nav aria-label="Nexus" className="nx-tabs">{tabs.map(t=><a key={t.id} href={'#/'+t.id} onPointerEnter={t.warm} onFocus={t.warm} aria-current={tab===t.id?'page':undefined} aria-label={t.badge?t.label+', '+t.badge.label:undefined} title={(t.badge?t.badge.label+' ':'')+t.hint}>{t.label}{t.badge&&<b aria-hidden>{t.badge.text}</b>}</a>)}</nav>
   <div className="nx-page-actions"><div ref={SetSlot} className="contents"/>{views}</div>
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
