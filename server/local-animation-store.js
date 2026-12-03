import {mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

export function localAnimationStore(root){
 const writes=new Map();
 async function readVersion(key){
  try{return JSON.parse(await readFile(path.join(root,key),'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
 }
 return {
  readVersion,
  async read(key){return (await readVersion(key))?.value??null;},
  async write(key,value,{create=false,version}={}){
   const pending=(writes.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
    const existing=create||version!==undefined?await readVersion(key):null;
    if(create&&existing||version!==undefined&&existing?.version!==version){
     throw Object.assign(new Error('Task record changed'),{code:412});
    }
    const target=path.join(root,key),temp=`${target}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(target),{recursive:true});
    try{
     await writeFile(temp,JSON.stringify({value,version:randomUUID()}));
     await rename(temp,target);
    }finally{await rm(temp,{force:true});}
   });
   writes.set(key,pending);
   try{await pending;}finally{if(writes.get(key)===pending)writes.delete(key);}
  },
  async list(directory){
   try{return (await readdir(path.join(root,directory))).map(name=>directory+name);}
   catch(error){if(error.code==='ENOENT')return [];throw error;}
  },
 };
}
