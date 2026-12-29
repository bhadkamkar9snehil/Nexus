/** Five places. Each has the tabs shown in the top bar. */
export type Place='activity'|'messages'|'work'|'agents'|'settings';
export type Where={place:Place;tab:string;arg:string};
export const places:{id:Place;label:string;tabs:[string,string][]}[]=[
 {id:'activity',label:'Home',tabs:[['now','Overview'],['calls','Calls'],['review','Review'],['usage','Usage'],['health','Health']]},
 {id:'messages',label:'Messages',tabs:[]},
 {id:'work',label:'Work',tabs:[['tasks','Tasks'],['workflows','Workflows'],['commands','Commands']]},
 {id:'agents',label:'Agents',tabs:[['agents','Agents'],['automation','Automation'],['knowledge','Knowledge'],['tools','Tools'],['rules','Rules & limits']]},
 {id:'settings',label:'Settings',tabs:[['general','General'],['devices','Devices'],['updates','Updates'],['keys','Keys'],['guide','Guide']]},
];
// Addresses from before the five places. The Mac menu, the Windows tray, notifications and saved links still use them.
const earlier:Record<string,(a:string,b:string)=>[Place,string,string]>={
 overview:(a,b)=>['activity',a==='activity'?'calls':a,b],observability:a=>['activity','calls',a],health:()=>['activity','health',''],usage:()=>['activity','usage',''],
 tasks:()=>['work','commands',''],workflows:a=>['work','workflows',a],workboard:a=>['work','tasks',a],
 fleet:()=>['agents','agents',''],tools:()=>['agents','tools',''],inbox:a=>['messages','',a],peers:()=>['settings','devices',''],updates:()=>['settings','updates',''],
};
const decode=(s:string)=>{try{return decodeURIComponent(s);}catch{return '';}};
export function locate(hash:string):Where{
 const [first='',second='',third='']=hash.replace(/^#?\/?/,'').split('/').map(decode);
 const [id,tab,arg]=earlier[first]?.(second,third)??(first==='messages'?[first,'',second]:[first,second,third]);
 const place=places.find(p=>p.id===id)??places[0];
 return {place:place.id,tab:(place.tabs.find(t=>t[0]===tab)??place.tabs[0])?.[0]??'',arg};
}
