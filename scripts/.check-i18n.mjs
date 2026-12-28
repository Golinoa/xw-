import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root='D:/Coding/ERP/admin-clean/apps/web-antd/src';
const dirs=[
  `${root}/views/trade/order`,`${root}/views/trade/tourists`,
  `${root}/views/crm/leads`,`${root}/views/finance/receipts`,
  `${root}/views/finance/applications`,`${root}/views/finance/settlements`,
];
const single=[`${root}/views/finance/finance-application-display.ts`,`${root}/views/finance/finance-application-form-modal.vue`];
function walk(d,out=[]){for(const e of readdirSync(d)){const p=join(d,e);statSync(p).isDirectory()?walk(p,out):out.push(p);}return out;}
const files=[...dirs.flatMap((d)=>walk(d)),...single];
const keys=new Set();
for(const f of files){const s=readFileSync(f,'utf8');for(const m of s.matchAll(/shell\.[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*/g))keys.add(m[0]);}
console.log('扫描文件数',files.length,'键数',keys.size);
for(const lang of ['zh-CN','en-US']){
  const dict=JSON.parse(readFileSync(`${root}/locales/langs/${lang}/shell.json`,'utf8'));
  const missing=[...keys].filter(k=>{let cur=dict;for(const part of k.split('.').slice(1)){if(cur&&typeof cur==='object'&&part in cur)cur=cur[part];else return true;}return false;});
  console.log(`${lang}: 缺失 ${missing.length}`);
  if(missing.length)console.log(missing.slice(0,25).join('\n'));
}
