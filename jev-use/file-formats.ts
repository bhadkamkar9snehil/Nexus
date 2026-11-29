import {guardPath} from './read-text-file.js';
import {readBounded,sha256} from './file-io.js';

export async function readImage(o:{path:string;allowedRoots?:string[]}){
  const path=await guardPath(o.path,o.allowedRoots,'NEXUS_READ_ROOTS');
  const bytes=await readBounded(path,25*1024*1024,'Image exceeds 25 MiB');
  const {default:sharp}=await import('sharp');
  const image=sharp(bytes,{limitInputPixels:16_000_000,failOn:'error'});
  const meta=await image.metadata();
  if(!['jpeg','png','webp','gif','tiff','heif','avif'].includes(meta.format??''))throw new Error('Supported raster image required');
  // Return a bounded local preview, not an unbounded binary or an inference request.
  for(const size of [1600,1024,640]){
    const result=await image.clone().rotate().resize(size,size,{fit:'inside',withoutEnlargement:true})
      .flatten({background:'#ffffff'}).jpeg({quality:80}).toBuffer({resolveWithObject:true});
    if(result.data.length<=256*1024)return {status:'done',path,width:result.info.width,height:result.info.height,
      original_width:meta.width,original_height:meta.height,format:'jpeg',mimeType:'image/jpeg',bytes:result.data.length,
      sha256:sha256(bytes),preview:true,blob:result.data.toString('base64'),decisions:0};
  }
  throw new Error('Image preview exceeds response bound');
}
