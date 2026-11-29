// One transactional local event journal shared with peer message storage.
import {writeEvent,queryEvents} from './peer-message-store.mjs';
export async function emit(root,event){return writeEvent(root,event)}
export const cursorOf=seq=>'s'+seq;
export function parseCursor(cursor){
 const m=/^s(\d{1,15})$/.exec(cursor??'');
 if(!m)throw Error('Invalid cursor');
 return Number(m[1]);
}
export async function readEvents(root,query){return queryEvents(root,query)}
