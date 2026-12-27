export function handlePeerInstaller(root:string,ip:string,authorization:string,body:object,options?:object):Promise<{status:number;json?:any;file?:{path:string;size:number;from:number}}>;
export function installerFromPeer(root:string,request:{file:string|null;sha256:string|null;offset?:number},fetcher?:typeof fetch):Promise<{response:Response;size:number;peer:string}|null>;
export function announceVersion(root:string,options?:{fetcher?:typeof fetch}):Promise<string[]>;
