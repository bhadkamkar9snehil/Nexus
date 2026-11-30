import type {ComponentProps,ReactNode} from 'react';
import {cn} from './utils';
type RegionProps=ComponentProps<'div'>&{primary?:boolean;fill?:boolean};
export function ScrollRegion({className,primary,fill,...props}:RegionProps){
 return <div role="region" tabIndex={0} {...props} className={cn('nexus-scroll',primary&&'nexus-scroll-main',fill&&'nexus-scroll-fill',className)}/>;
}
export function MetricStrip({className,...props}:ComponentProps<'div'>){
 return <div role="group" tabIndex={0} {...props} className={cn('nexus-kpis',className)}/>;
}
export function PageFrame({workspace,children,header}:{workspace:boolean;children:ReactNode;header?:ReactNode}){
 return <div className={cn('nexus-page',workspace&&'nexus-page-workspace')}>{header}<div className="nexus-page-body">{children}</div></div>;
}
