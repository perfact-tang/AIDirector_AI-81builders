import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';

export function fakeBucket(){
 const objects=new Map(),metadata=new Map();
 let sequence=0;
 const missing=()=>Object.assign(new Error('Not found'),{code:404});
 function put(name,bytes,options={}){
  objects.set(name,bytes);
  metadata.set(name,{...options.metadata,contentType:options.contentType||options.metadata?.contentType,generation:String(++sequence),updated:new Date().toISOString()});
 }
 return {objects,file(name,{generation}={}){return {
  name,
  async getMetadata(){if(!objects.has(name)||generation!==undefined&&generation!==metadata.get(name)?.generation)throw missing();return [metadata.get(name)];},
  async save(bytes,options={}){
   const expected=options.preconditionOpts?.ifGenerationMatch;
   if(expected!==undefined&&String(expected)!==(metadata.get(name)?.generation||'0'))throw Object.assign(new Error('Object generation changed'),{code:412});
   put(name,Buffer.from(bytes),options);
  },
  async download({destination}={}){
   if(!objects.has(name)||generation!==undefined&&generation!==metadata.get(name)?.generation)throw missing();
   const bytes=Buffer.from(objects.get(name));
   if(destination){await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes);}
   return [bytes];
  },
  async delete(){if(!objects.has(name))throw missing();objects.delete(name);metadata.delete(name);},
 };},async upload(local,{destination,...options}){put(destination,await readFile(local),options);},
 async getFiles({prefix}){return [[...objects.keys()].filter(name=>name.startsWith(prefix)).map(name=>({name,metadata:metadata.get(name)}))];}};
}
