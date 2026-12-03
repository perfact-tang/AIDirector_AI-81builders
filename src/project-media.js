const projectAsset=/^\/api\/projects\/([\w-]{16,80})\/assets\/(image|audio)\/([a-f0-9]{64})-([a-f0-9]+-\d+)$/;
const characterImage=/^\/api\/projects\/([\w-]{16,80})\/images\/(CHAR-[\w-]+)(?:\?v=(\d+))?$/;
export function projectAssetPath(url){
 const match=typeof url==='string'&&projectAsset.exec(url);
 return match?{projectId:match[1],type:match[2],digest:match[3],mediaKey:match[4].replace('-',':')}:null;
}
export function characterImagePath(url){
 const match=typeof url==='string'&&characterImage.exec(url);
 return match?{projectId:match[1],characterId:match[2],version:match[3]}:null;
}

// The workspace and portable JSON both include media, so update their matching fields together.
export function mapProjectMedia(project,replace){
 const workspace=project.director_workspace;
 function transformClip(clip,field){
  if(!clip)return;
  const value=clip[field]||clip.url;
  const media=replace(value,'audio');
  if(media===value)return;
  if(media?.startsWith('data:'))clip[field]=media;
  else{clip.url=media;delete clip[field];}
 }
 for(const clip of Object.values(workspace?.voice?.clips||{}))transformClip(clip,'dataUrl');
 for(const draft of workspace?.video?.drafts||[]){
  if(draft.image)draft.image=replace(draft.image,'image');
  if(draft.previousFrame?.image)draft.previousFrame.image=replace(draft.previousFrame.image,'image');
 }
 for(const segment of project.project.storyboard)for(const shot of segment.mvinfo){
  const assets=shot.generated_assets;
  if(typeof assets?.voice_audio==='string')assets.voice_audio=replace(assets.voice_audio,'audio');
  else transformClip(assets?.voice_audio,'data_url');
  if(assets?.previous_frame?.image)assets.previous_frame.image=replace(assets.previous_frame.image,'image');
 }
 return project;
}
