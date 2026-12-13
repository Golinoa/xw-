import { chromium } from 'playwright';
const browser=await chromium.launch({headless:true,channel:'chrome'});
const page=await browser.newPage();
let apikey='';
page.on('request',r=>{ if(!apikey && r.url().includes('supabase.co')) apikey=r.headers().apikey||''; });
await page.goto('https://udone-oms-production.qq151536422.workers.dev/',{waitUntil:'networkidle',timeout:60_000});
await page.getByPlaceholder('用户名或手机号').fill('admin_55');
await page.getByPlaceholder('请输入密码').fill('fixture-password');
await page.getByRole('button',{name:'login'}).click();
await page.waitForTimeout(2500);
const out=await page.evaluate(async (apikey)=>{
 const base='https://uxshseqgleiqyopnmomt.supabase.co/rest/v1';
 const h={apikey,Authorization:'Bearer '+apikey};
 const spec=await fetch(base,{headers:h}).then(async r=>({status:r.status,text:(await r.text()).slice(0,200_000)}));
 let defs={}; try{const j=JSON.parse(spec.text); defs={ paths:Object.keys(j.paths||{}), schemas:Object.keys(j.components?.schemas||{}) };}catch(error){defs={parseError:String(error)};}
 const tables=['profiles','orders','leads','customers','finance_applications','organizations','organization_members','audit_events','company_settings','departure_cities'];
 const probes=[];
 for(const t of tables){ const r=await fetch(base+'/{'+t+'}?select=*&limit=1',{headers:{...h,Accept:'application/json'}}); const body=await r.text(); probes.push({t,status:r.status,body:body.slice(0,180)}); }
 return {specStatus:spec.status,defs,probes};
},apikey);
console.log('SPEC_STATUS',out.specStatus);
console.log('PATHS',JSON.stringify(out.defs.paths||[]));
console.log('SCHEMAS',JSON.stringify(out.defs.schemas||out.defs.parseError||[]));
console.log('PROBES',JSON.stringify(out.probes,null,1));
await browser.close();
