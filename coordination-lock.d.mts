export function periodic(run:()=>void|Promise<void>,ms:number,onError:(error:unknown)=>void,firstMs?:number):()=>void;
export function serialize<T>(queue:Map<string,Promise<T>>,key:string,operation:()=>T|Promise<T>):Promise<T>;
export function saveJSON(path:string,value:unknown,indent?:number,exclusive?:boolean):Promise<void>;
