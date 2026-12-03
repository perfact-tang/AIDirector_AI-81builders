import {browserOwner} from './browser-owner.js';
import {characterImagePath,mapProjectMedia,projectAssetPath} from './project-media.js';
const savedImages=new Map();
export async function apiJSON(url,options={}){
 const response=await fetch(url,{...options,headers:{'Content-Type':'application/json',...options.headers}});if(response.status===204)return null;const data=await response.json();if(!response.ok){if(response.status===401)location.assign('/');throw new Error(data.error||'请求失败。');}return data;
}
export async function cloudSave(input){
 const data=structuredClone(input),id=data._cloudId;
 // Upload images separately to stay below Cloud Run's HTTP request limit.
 for(const character of data.project.characters){const asset=character.generated_assets?.image;const image=typeof asset==='string'?asset:asset?.data_url??asset?.dataUrl;
  if(image){const cacheKey=JSON.stringify([browserOwner(),id,character.character_id]),cached=savedImages.get(cacheKey);if(cached?.image===image){character.generated_assets={...character.generated_assets,image:cached.saved};continue;}if(typeof asset==='object'&&asset.storage_path){character.generated_assets={...character.generated_assets,image:{storage_path:asset.storage_path}};continue;}const saved=await apiJSON(`/api/projects/${id}/images/${character.character_id}`,{method:'POST',body:JSON.stringify({image})});character.generated_assets={...character.generated_assets,image:saved};savedImages.set(cacheKey,{image,saved});}
 }
 // Preserve embedded narration for imported projects: their old /api/audio URLs
 // may point to another machine or another Firebase user. Native cloud narration sends its authenticated URL for playback and recovery.
 return apiJSON('/api/projects/'+id,{method:'POST',body:JSON.stringify(data)});
}

export async function fetchMediaData(url,options){
 const res=await fetch(url,options);
 if(!res.ok)throw new Error('参考素材无法读取，请刷新项目或重新上传素材。');
 const blob=await res.blob();
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);
 });
}

export async function portableProject(snapshot,{cloud=false}={}){
 const data=structuredClone(snapshot),media=new Map();
 const collect=value=>{if(projectAssetPath(value)||/^\/api\/audio\/[a-f0-9]{64}\.mp3$/.test(value||''))media.set(value,null);return value;};
 mapProjectMedia(data,collect);
 for(const character of data.project.characters){
  const image=character.generated_assets?.image;
  if(characterImagePath(image?.url))media.set(image.url,null);
 }
 const urls=[...media.keys()];
 for(let i=0;i<urls.length;i+=6)await Promise.all(urls.slice(i,i+6).map(async url=>{
  try{media.set(url,await fetchMediaData(url));}catch(e){if(cloud)throw e;}
 }));
 mapProjectMedia(data,value=>media.get(value)||value);
 for(const character of data.project.characters){
  const image=character.generated_assets?.image,value=media.get(image?.url);
  if(value)character.generated_assets.image={data_url:value};
 }
 return data;
}
