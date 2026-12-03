export const videoStatusLabels={
 waiting:'等待生成',preparing_frame:'正在提取上一镜头尾帧…',submitting:'正在上传素材并提交',
 moderating:'正在审核提示词与素材',translating:'正在准备模型提示词',queued:'已排队，等待生成',
 in_progress:'正在生成动画',saving:'正在保存动画与配音',completed:'生成完成',failed:'生成失败',
 canceled:'任务已结束',submission_unknown:'提交状态待确认，请先检查 ai& 控制台',
};
export const videoFinished=job=>['failed','canceled','submission_unknown'].includes(job?.status)||(job?.status==='completed'&&!!job.url);
export const animationTaskActive=task=>['queued','running','paused'].includes(task.status)||task.current!==null;
export function videoFailureLabel(shot){
 if(shot.errorCode==='moderation_blocked'||shot.error==='提示词或参考素材未通过内容审核，请修改后重试。')return 'ai& 内容审核未通过';
 if(shot.errorCode==='moderation_unavailable')return 'ai& 内容审核服务暂不可用';
 return videoStatusLabels[shot.status];
}

export function mergeAnimationJobs(state,tasks){
 const jobs={...state.jobs};
 for(const task of [...tasks].reverse()){
  task.items.forEach((item,taskPosition)=>{
   const {index,shotId,...result}=item,old=jobs[index];
   if(index>=state.drafts.length||old?.id!==item.id&&old?.createdAt>task.createdAt)return;
   const same=old?.id===item.id;
   const previous=old?.url&&!same?{
    id:old.id,url:old.url,revision:old.revision,aspect:old.aspect,audioLocked:old.audioLocked,audioPolicy:old.audioPolicy,status:'completed',
   }:old?.previous;
   const updates={...result,createdAt:task.createdAt,taskId:task.id,taskPosition,previous:item.url?undefined:previous};
   if(same&&old.audioRepairAt){updates.audioLocked=old.audioLocked;updates.audioPolicy=old.audioPolicy;}
   jobs[index]={...(same?old:{}),...updates};
  });
 }
 return JSON.stringify(state.jobs)===JSON.stringify(jobs)?state:{...state,jobs};
}
