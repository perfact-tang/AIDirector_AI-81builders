import express from 'express';
import {createHash} from 'node:crypto';
import {parseProjectFile} from '../src/project-file.js';
import {projectAssetPath} from '../src/project-media.js';
import {fingerprint} from '../src/video-references.js';
import {imagePreview} from './media-tools.js';
import {persistProjectMedia,readProjectAsset,separateProjectMedia} from './project-media.js';

export const validProjectId=id=>typeof id==='string'&&/^[\w-]{16,80}$/.test(id);
const validCharacter=id=>/^CHAR-[\w-]+$/.test(id);
export function projectId(data){return validProjectId(data._cloudId)?data._cloudId:createHash('sha256').update(JSON.stringify([data.exported_at,data.project.proposal_id,data.project.direction_name])).digest('hex').slice(0,32);}
const imageKey=(id,character)=>`images/${id}/${character}.image`;
function imageBytes(value){const match=typeof value==='string'&&/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value);if(!match)throw new Error('图片格式无效。');const bytes=Buffer.from(match[2],'base64');if(!bytes.length||bytes.length>10*1024*1024)throw new Error('图片大小必须在10MB以内。');return {bytes,mime:match[1]};}
function sendMedia(req,res,asset){
 const {bytes,mime}=asset;
 res.set({'Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff'}).type(mime);
 if(mime.startsWith('audio/')){
  res.set('Accept-Ranges','bytes');
  const range=req.range(bytes.length);
  if(range===-1)return res.set('Content-Range',`bytes */${bytes.length}`).sendStatus(416);
  if(range?.type==='bytes'&&range.length===1){
   const {start,end}=range[0];
   return res.status(206).set('Content-Range',`bytes ${start}-${end}/${bytes.length}`).send(bytes.subarray(start,end+1));
  }
 }
 return res.send(bytes);
}
function describeImage(id,character,metadata={}){
 const base=`/api/projects/${id}/images/${character}`;
 const version=metadata.generation,versionQuery=version?`v=${version}&`:'';
 return {url:version?`${base}?v=${version}`:base,previewUrl:`${base}?${versionQuery}preview=1`,mediaKey:metadata.metadata?.mediaKey,modifiedAt:Date.parse(metadata.updated)||undefined};
}
async function saveImage(store,id,character,image){
 const {bytes,mime}=imageBytes(image),key=imageKey(id,character),mediaKey=fingerprint(image);
 const metadata=await store.bytes(key,bytes,mime,{mediaKey});
 // Keep the existing image sidecar readable by earlier revisions.
 await store.write(key+'.json',{mime});
 return {...describeImage(id,character,metadata),storage_path:store.objectPath(key)};
}
export async function saveProject(store,input,id=projectId(input)){
 const data=parseProjectFile(input);data._cloudId=id;delete data._localId;
 for(const character of data.project.characters){
  const image=character.generated_assets?.image,value=typeof image==='string'?image:image?.data_url??image?.dataUrl;
  if(value){const saved=await saveImage(store,id,character.character_id,value);character.generated_assets={...character.generated_assets,image:{storage_path:saved.storage_path}};}
 }
 await persistProjectMedia(store,data,id);
 await store.write(`projects/${id}.json`,data);
 await store.write(`projects/${id}.summary.json`,{id,name:data.project.direction_name,updatedAt:new Date().toISOString(),characters:data.project.characters.length,shots:data.project.storyboard.reduce((n,s)=>n+s.mvinfo.length,0)});
 return {id};
}
export async function loadProject(store,id){
 const [data,files]=await Promise.all([store.read(`projects/${id}.json`),store.listMetadata(`images/${id}/`)]);
 if(!data)return null;
 const images=new Map(files.map(file=>[file.key,file]));
 for(const character of data.project.characters){
  const key=imageKey(id,character.character_id),metadata=images.get(key);
  if(metadata)character.generated_assets={...character.generated_assets,image:{...describeImage(id,character.character_id,metadata),storage_path:store.objectPath(key)}};
 }
 separateProjectMedia(data,id);
 return {...data,_cloudId:id};
}
export function projectsRouter(getStore){
 const router=express.Router();
 router.param('id',(_req,res,next,id)=>validProjectId(id)?next():res.sendStatus(404));
 router.get('/',async(req,res)=>{const store=getStore(req);const keys=await store.list('projects/');const items=await Promise.all(keys.filter(k=>k.endsWith('.summary.json')).map(k=>store.read(k)));res.json({projects:items.filter(Boolean).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))});});
 router.get('/:id',async(req,res)=>{const data=await loadProject(getStore(req),req.params.id);data?res.json(data):res.status(404).json({error:'项目不存在。'});});
 router.post('/:id',async(req,res)=>{try{res.json(await saveProject(getStore(req),req.body,req.params.id));}catch(e){res.status(400).json({error:e.message});}});
 router.post('/:id/images/:character',async(req,res)=>{
  const {id,character}=req.params;if(!validCharacter(character))return res.sendStatus(400);
  try{res.json(await saveImage(getStore(req),id,character,req.body?.image));}catch(e){res.status(400).json({error:e.message});}
 });
 router.get('/:id/images/:character',async(req,res)=>{
  const {id,character}=req.params,version=req.query.v;
  if(!validCharacter(character)||version!==undefined&&(typeof version!=='string'||!/^\d+$/.test(version)))return res.sendStatus(404);
  const store=getStore(req),key=imageKey(id,character),preview=req.query.preview==='1';
  const cacheKey=preview&&version?`previews/${id}/${character}.${version}.v1.jpg`:null;
  let asset=cacheKey?await store.media(cacheKey):null;
  if(!asset){
   asset=await store.media(key,{version});if(!asset)return res.sendStatus(404);
   if(preview){
    asset={bytes:await imagePreview(asset.bytes),mime:'image/jpeg'};
    if(cacheKey)await store.bytes(cacheKey,asset.bytes,asset.mime);
   }
  }
  sendMedia(req,res,asset);
 });
 router.get('/:id/assets/:type/:key',async(req,res)=>{
  const ref=projectAssetPath(req.path.replace(/^\//,'/api/projects/'));
  if(!ref)return res.sendStatus(404);
  const asset=await readProjectAsset(getStore(req),ref);if(!asset)return res.sendStatus(404);
  sendMedia(req,res,asset);
 });
 return router;
}
