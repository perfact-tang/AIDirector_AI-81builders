import {mkdir} from 'node:fs/promises';
import path from 'node:path';
export const ownerKey=uid=>Buffer.from(uid).toString('base64url');
export function createCloudStore(bucket,uid){
 if(typeof uid!=='string'||!uid)throw new Error('Missing authenticated owner');
 const prefix=`ai-director/users/${ownerKey(uid)}/`;
 const file=key=>{if(!/^[\w./-]+$/.test(key)||key.includes('..')||key.startsWith('/'))throw new Error('Invalid object path');return bucket.file(prefix+key);};
 return {prefix,
  async read(key){try{return JSON.parse((await file(key).download())[0].toString('utf8'));}catch(e){if(e.code===404)return null;throw e;}},
  async readVersion(key){
   const object=file(key);
   for(;;){
    const [metadata]=await object.getMetadata().catch(e=>{if(e.code===404)return [];throw e;});
    if(!metadata)return null;
    try{
     const [bytes]=await bucket.file(object.name,{generation:metadata.generation}).download();
     return {value:JSON.parse(bytes.toString('utf8')),version:metadata.generation};
    }catch(e){if(e.code!==404)throw e;}
   }
  },
  async write(key,value,{create=false,version}={}){await file(key).save(JSON.stringify(value),{resumable:false,contentType:'application/json',metadata:{cacheControl:'private, no-store'},...(create||version!==undefined?{preconditionOpts:{ifGenerationMatch:create?0:version}}:{})});},
  async bytes(key,bytes,contentType,fields){
   const object=file(key);
   await object.save(bytes,{resumable:false,contentType,metadata:{cacheControl:'private, no-store',...(fields?{metadata:fields}:{})}});
   return fields?(await object.getMetadata())[0]:undefined;
  },
  async media(key,{version}={}){
   const object=file(key),source=version?bucket.file(object.name,{generation:version}):object;
   try{
    const [[metadata],[bytes]]=await Promise.all([source.getMetadata(),source.download()]);
    return {bytes,mime:metadata.contentType};
   }catch(error){if(error.code===404)return null;throw error;}
  },
  async upload(key,local,contentType){await bucket.upload(local,{destination:prefix+key,resumable:false,metadata:{contentType,cacheControl:'private, no-store'}});},
  async download(key,local){await mkdir(path.dirname(local),{recursive:true});await file(key).download({destination:local});return local;},
  async buffer(key){return (await file(key).download())[0];},
  async list(directory,{all=false}={}){const [files]=await bucket.getFiles({prefix:prefix+directory,...(all?{}:{maxResults:1000,autoPaginate:false})});return files.map(f=>f.name.slice(prefix.length));},
  async listMetadata(directory){
   const [files]=await bucket.getFiles({prefix:prefix+directory});
   return files.map(f=>({key:f.name.slice(prefix.length),...f.metadata}));
  },
  async remove(key){try{await file(key).delete();}catch(e){if(e.code!==404)throw e;}},
  objectPath:key=>prefix+key,
 };
}
