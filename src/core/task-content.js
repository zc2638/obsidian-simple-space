import captureFiles from './capture-files.cjs';

export const TASK_HEADER='# 待办任务\n\n';

export function taskStorageConfig(config={}){
 const notePath=config.inboxPath??'Simple Space/待办任务/待办任务.md';
 const parent=notePath.includes('/')?notePath.slice(0,notePath.lastIndexOf('/')):'.';
 const noteFolder=config.noteFolder??parent;
 return captureFiles.normalizeCaptureConfig({saveMode:config.saveMode??'single',noteFolder,notePath,
  attachmentFolder:(noteFolder==='.'?'':noteFolder+'/')+'附件',splitBySize:config.splitBySize??true,maxFileSizeKB:config.maxFileSizeKB??1024});
}

export function requiredTaskTitle(title){
 const value=title?.trim();
 if(!value||/[\r\n]/.test(value))throw new Error('请输入单行待办标题。');
 return value;
}

export function taskDescriptionLines(description){
 const text=description.replace(/^(?:[^\S\r\n]*\r?\n)+|(?:\r?\n[^\S\r\n]*)+$/g,'');
 return text.trim()?text.split(/\r?\n/):[];
}

export function formatTaskEntry({title,description='',links=[],markers=''}){
 const details=[...taskDescriptionLines(description),...links].map(line=>'  '+line).join('\n');
 return '\n'+(markers?markers+'\n':'')+'- [ ] '+requiredTaskTitle(title)+'\n'+(details?details+'\n':'');
}
