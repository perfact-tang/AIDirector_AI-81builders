import {useEffect,useState} from 'react';
import {apiJSON} from './cloud-projects.js';

export const animationTasksPath='/api/animation-tasks';
const post=(url,body)=>apiJSON(url,{method:'POST',body:JSON.stringify(body)});
export const controlAnimationTask=(id,action)=>post(`${animationTasksPath}/${id}/${action}`);

export async function submitAnimationTask({id,projectId,title,entries},onProgress){
 const url=`${animationTasksPath}/${id}`;
 await post(animationTasksPath,{id,projectId,title,shots:entries.map(({index,body,sourceId})=>({index,id:body.requestId,shotId:body.shotId,sourceId}))});
 for(const [position,entry] of entries.entries()){
  await post(`${url}/shots/${position}`,entry.body);
  onProgress(position+1);
 }
 try{return await post(`${url}/start`);}
 catch(error){error.startAttempted=true;throw error;}
}

export function useAnimationTasks(projectId,enabled=true){
 const [tasks,setTasks]=useState(null),[error,setError]=useState(''),[version,setVersion]=useState(0);
 useEffect(()=>{
  if(!enabled)return;
  const controller=new AbortController();let timer;
  const url=projectId?`${animationTasksPath}?projectId=${encodeURIComponent(projectId)}`:animationTasksPath;
  async function refresh(){
   try{
    const result=await apiJSON(url,{signal:controller.signal});
    if(!controller.signal.aborted){setTasks(result.tasks);setError('');}
   }catch(e){if(!controller.signal.aborted)setError(e.message);}
   if(!controller.signal.aborted)timer=setTimeout(refresh,4000);
  }
  refresh();
  return ()=>{controller.abort();clearTimeout(timer);};
 },[projectId,version,enabled]);
 function remember(task){
  setTasks(current=>[task,...(current||[]).filter(item=>item.id!==task.id)].sort((a,b)=>b.createdAt-a.createdAt));
 }
 return {tasks,error,remember,refresh:()=>setVersion(v=>v+1)};
}
