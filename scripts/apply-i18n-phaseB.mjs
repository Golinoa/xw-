import { readFileSync, writeFileSync } from 'node:fs';
const root='D:/Coding/ERP/admin-clean/apps/web-antd/src/locales/langs';
const table=JSON.parse(readFileSync('D:/Coding/ERP/scripts/i18n-phaseB.json','utf8'));
const zhKeys=Object.entries(table).flatMap(([s,d])=>Object.keys(d.zh).map(k=>`${s}.${k}`)).sort();
const enKeys=Object.entries(table).flatMap(([s,d])=>Object.keys(d.en).map(k=>`${s}.${k}`)).sort();
if(JSON.stringify(zhKeys)!==JSON.stringify(enKeys)){console.error('键不对齐');process.exit(1);}
for(const [lang,file] of [['zh',`${root}/zh-CN/shell.json`],['en',`${root}/en-US/shell.json`]]){
  const dict=JSON.parse(readFileSync(file,'utf8'));
  for(const [section,val] of Object.entries(table)) dict[section]={...(dict[section]??{}),...val[lang]};
  writeFileSync(file,JSON.stringify(dict,null,2)+'\n');
  console.log(`${lang}: +${zhKeys.length} 键`);
}
