export type Locale='zh-CN'|'en';
export const localeKey='worldforge.ui.language';
export function loadLocale(storage:()=>Pick<Storage,'getItem'>=()=>window.localStorage):Locale {
  try{return storage().getItem(localeKey)==='en'?'en':'zh-CN';}catch{return 'zh-CN';}
}
export const zh={
  language:'界面语言',preference:'仅在这台设备上保存。英文试用覆盖修改历史和恢复预览。世界内容和提示词保持原样。',
  preferenceFailed:'无法保存语言偏好，已恢复简体中文。',history:'修改历史',historyLink:'修改记录',
  items:'{count} 项',busy:'正在读取…',retry:'重试',failed:'无法完成操作，请重新读取后再试。',
  stale:'恢复预览已过期，请重新核对。',changed:'恢复范围、依赖或授权已改变，请重新预览。',
  incomplete:'历史记录或原件不完整，请先核对备份。',missing:'未找到当前世界可恢复的历史，请重新选择。',
  denied:'当前权限不能查看恢复差异。',reused:'恢复操作编号已被使用，请重新预览。',
  uncertain:'暂时无法确定恢复结果。请核对原操作，或到修改历史查看。',
} as const;
export type Message=keyof typeof zh;
type Translation=string|{one:string;other:string};
export const en:Partial<Record<Message,Translation>>={
  language:'Interface language',preference:'Saved on this device. The English preview covers history and recovery. Your content and prompts stay unchanged.',
  preferenceFailed:'Could not save the preference. Simplified Chinese has been restored.',history:'History',historyLink:'History',
  items:{one:'{count} item',other:'{count} items'},busy:'Loading…',retry:'Retry',failed:'Could not complete the action. Reload and try again.',
  stale:'This preview has expired. Preview the changes again.',changed:'The scope, dependencies or permissions changed. Preview again.',
  incomplete:'History or source data is incomplete. Check your backup first.',missing:'No matching history in this world. Choose another revision.',
  denied:'You do not have permission to view this recovery preview.',reused:'This operation ID has been used. Preview again.',
  uncertain:'The outcome is unknown. Check the original operation or open history.',
};
export const recoveryErrors:Record<string,Message>={
  recovery_stale:'stale',recovery_changed:'changed',recovery_incomplete:'incomplete',
  recovery_missing:'missing',recovery_denied:'denied',recovery_reused:'reused',
};
export function formatters(locale:Locale,english=en){
  const numbers=new Intl.NumberFormat(locale);
  const dates=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});
  const plurals=new Intl.PluralRules(locale);
  function t(id:Message,args:Record<string,string|number>={}){
    const entry=locale==='en'?english[id]:undefined;
    const template=typeof entry==='object'?(plurals.select(Number(args.count))==='one'?entry.one:entry.other):entry;
    return (template?.trim()?template:zh[id]??zh.failed).replace(/\{(\w+)\}/g,(_,key:string)=>{
      const value=args[key];
      return typeof value==='number'?numbers.format(value):value??'';
    });
  }
  return {t,number:numbers.format,date:(value:string|number)=>dates.format(new Date(value))};
}
