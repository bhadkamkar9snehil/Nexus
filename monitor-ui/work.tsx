import {Plus} from 'lucide-react';
import {PageActions} from './layout';
import {Button} from './upstream/button';
import {Workboard} from './agent-workspace';
import {WorkflowsView} from './workflows';
import {TasksView} from './tasks';
import {NewTask} from './new-task';
import type {Run} from './data';
export function WorkView({tab,arg,runs}:{tab:string;arg:string;runs:Run[]}){
 if(tab==='workflows')return <WorkflowsView initialId={arg}/>;
 if(tab==='commands')return <TasksView/>;
 if(arg==='new')return <NewTask/>;
 return <><PageActions><Button size="sm" onClick={()=>{location.hash='/work/tasks/new';}}><Plus/>New task</Button></PageActions><Workboard task={arg} runs={runs}/></>;
}
