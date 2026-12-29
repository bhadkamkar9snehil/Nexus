/** The tabs of the window. Devices and Calls have views of their own, chosen at the right of the top bar. */
export type Place='home'|'devices'|'messages'|'calls'|'tools'|'settings';
export type Where={place:Place;view:string;arg:string};
export const places:{id:Place;label:string;views:[string,string][]}[]=[
 {id:'home',label:'Home',views:[]},
 {id:'devices',label:'Devices',views:[['all','All'],['sharing','Sharing'],['network','Network'],['access','Access']]},
 {id:'messages',label:'Messages',views:[]},
 {id:'calls',label:'Calls',views:[['sessions','Sessions'],['calls','Calls'],['commands','Commands'],['review','Review'],['usage','Usage']]},
 {id:'tools',label:'Tools',views:[]},
 {id:'settings',label:'Settings',views:[]},
];
// Addresses of earlier versions. The Mac menu, the Windows tray, notifications and saved links still use them.
type Earlier=(a:string,b:string)=>[Place,string,string];
const calls:Earlier=(a,b)=>['calls',a,b],settings=(part:string):Earlier=>()=>['settings','',part];
const earlier:Record<string,Earlier>={
 overview:(a,b)=>a==='activity'?['calls','calls',b]:['home','',''],observability:a=>['calls','calls',a],health:settings('health'),usage:()=>['calls','usage',''],
 activity:(a,b)=>a==='health'?['settings','','health']:!a||a==='now'?['home','','']:calls(a,b),
 tasks:()=>['calls','commands',''],work:()=>['calls','commands',''],workboard:()=>['calls','commands',''],workflows:()=>['calls','commands',''],
 fleet:settings('apps'),agents:a=>a==='tools'?['tools','','']:['settings','','apps'],inbox:a=>['messages','',a],peers:()=>['devices','all',''],updates:settings('updates'),
};
const decode=(s:string)=>{try{return decodeURIComponent(s);}catch{return '';}};
export function locate(hash:string):Where{
 const [first='',second='',third='']=hash.replace(/^#?\/?/,'').split('/').map(decode);
 const place=places.find(p=>p.id===first);
 const [id,view,arg]=first==='settings'&&second==='devices'?['devices','all','']:place?(place.views.length?[first,second,third]:[first,'',second]):earlier[first]?.(second,third)??['home','',''];
 const found=places.find(p=>p.id===id)!;
 return {place:found.id,view:(found.views.find(v=>v[0]===view)??found.views[0])?.[0]??'',arg};
}
