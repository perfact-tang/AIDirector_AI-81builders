import {createHash} from 'node:crypto';
import {fingerprint} from '../src/video-references.js';
import {characterImagePath,mapProjectMedia,projectAssetPath} from '../src/project-media.js';

const nativeAudio=/^\/api\/audio\/([a-f0-9]{64}\.mp3)$/;
const mediaKey=(id,digest)=>`project-media/${id}/${digest}`;
const embeddedMedia={image:/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/,audio:/^data:audio\/(?:mpeg|mp3|wav|x-wav);base64,[A-Za-z0-9+/=]+$/};

export function separateProjectMedia(data,id){
 const embedded=new Map(),references=new Set();
 mapProjectMedia(data,(value,type)=>{
  const ref=projectAssetPath(value);
  if(ref?.projectId===id&&ref.type===type)references.add(ref.digest);
  if(typeof value!=='string'||!embeddedMedia[type].test(value))return value;
  const existing=embedded.get(value);
  if(existing)return existing.url;
  const digest=createHash('sha256').update(value).digest('hex');
  const url=`/api/projects/${id}/assets/${type}/${digest}-${fingerprint(value).replace(':','-')}`;
  embedded.set(value,{digest,url,value});references.add(digest);
  return url;
 });
 return {embedded,references};
}

export async function persistProjectMedia(store,data,id){
 const {embedded,references}=separateProjectMedia(data,id);
 const files=[...embedded.values()];
 if(references.size>files.length){
  // Older project snapshots embedded their assets. Copy any still referenced before replacing the snapshot.
  const old=await store.read(`projects/${id}.json`);
  if(old)for(const file of separateProjectMedia(old,id).embedded.values())if(references.has(file.digest)&&!embedded.has(file.value))files.push(file);
 }
 for(let i=0;i<files.length;i+=6)await Promise.all(files.slice(i,i+6).map(file=>{
  const mime=/^data:([^;]+);base64,/.exec(file.value)?.[1];
  if(mime)return store.bytes(mediaKey(id,file.digest),Buffer.from(file.value.split(',')[1],'base64'),mime);
 }));
}

export async function readProjectAsset(store,ref){
 const result=await store.media(mediaKey(ref.projectId,ref.digest));
 if(result)return result.mime?.startsWith(ref.type+'/')?result:null;
 const legacy=await store.read(`projects/${ref.projectId}.json`);
 if(!legacy)return null;
 const item=[...separateProjectMedia(legacy,ref.projectId).embedded.values()].find(file=>file.digest===ref.digest);
 if(!item)return null;
 const [header,base64]=item.value.split(',');
 const mime=header.slice(5,-7);
 return mime.startsWith(ref.type+'/')?{mime,bytes:Buffer.from(base64,'base64')}:null;
}

export async function resolveProjectAsset(store,id,url,type){
 if(typeof url!=='string'||url.startsWith('data:'))return url;
 const project=projectAssetPath(url),character=characterImagePath(url),audio=nativeAudio.exec(url);
 let asset;
 if(project?.projectId===id&&project.type===type)asset=await readProjectAsset(store,project);
 if(type==='image'&&character?.projectId===id)asset=await store.media(`images/${id}/${character.characterId}.image`,{version:character.version});
 if(audio&&type==='audio')asset=await store.media(`audio/${audio[1]}`);
 if(!asset)throw new Error('参考素材无法读取，请刷新项目或重新上传素材。');
 return `data:${asset.mime};base64,${asset.bytes.toString('base64')}`;
}
