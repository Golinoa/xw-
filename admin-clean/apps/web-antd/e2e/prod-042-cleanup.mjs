import { chromium } from 'playwright';
const BASE='https://udone-oms-production.qq151536422.workers.dev';const ORG='7c448f21-b953-4060-9f56-a7b6bceeffb0';
const browser=await chromium.launch({channel:'chrome',headless:true,proxy:{bypass:'127.0.0.1,localhost',server:'http://127.0.0.1:7897'}});
const page=await browser.newPage({viewport:{width:1440,height:1000}});
let auth='';page.on('request',r=>{if(!auth&&r.url().includes('/api/')){const h=r.headers();if(h.authorization)auth=h.authorization;}});
const api=(p,init={})=>page.evaluate(async({p,init,ORG,auth})=>{const res=await fetch(p,{...init,headers:{'Content-Type':'application/json',Authorization:auth,'X-Organization-ID':ORG,...(init.headers??{})}});return{status:res.status,body:await res.json().catch(()=>null)}},{p,init,ORG,auth});
await page.goto(BASE+'/',{waitUntil:'networkidle',timeout:60000});
await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
await page.getByRole('button',{name:'login'}).click();await page.waitForTimeout(7000);
const list=await api('/api/finance-applications?page=1&pageSize=100');
const items=(list.body?.items??[]).filter(x=>String(x.remark??'').startsWith('P0'));
console.log('CANDIDATES',items.length,items.map(x=>x.status).join(','));
for(const it of items){await api('/api/finance-applications/batch',{method:'POST',body:JSON.stringify({action:'delete',ids:[it.id]})});}
const after=await api('/api/finance-applications?page=1&pageSize=100&includeDeleted=true');
console.log('TRASH_SCAN',after.status,(after.body?.items??[]).length);
const trash=(after.body?.items??[]).filter(x=>String(x.remark??'').startsWith('P0'));
for(const it of trash){await api('/api/finance-applications/batch',{method:'POST',body:JSON.stringify({action:'purge',ids:[it.id]})});}
const fin=await api('/api/finance-applications?page=1&pageSize=100');
console.log('REMAIN_P0',(fin.body?.items??[]).filter(x=>String(x.remark??'').startsWith('P0')).length,'TOTAL',(fin.body?.items??[]).length);
await browser.close();
