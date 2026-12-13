import { chromium } from 'playwright';
const browser=await chromium.launch({headless:true,channel:'chrome'});
const page=await browser.newPage();
let apikey=''; page.on('request',r=>{if(!apikey&&r.url().includes('supabase.co'))apikey=r.headers().apikey||'';});
await page.goto('https://udone-oms-production.qq151536422.workers.dev/',{waitUntil:'networkidle',timeout:60_000});
await page.getByPlaceholder('用户名或手机号').fill('admin_55'); await page.getByPlaceholder('请输入密码').fill('fixture-password');
await page.getByRole('button',{name:'login'}).click(); await page.waitForTimeout(2500);
const out=await page.evaluate(async(apikey)=>{
 const base='https://uxshseqgleiqyopnmomt.supabase.co/rest/v1'; const h={apikey,Authorization:'Bearer '+apikey,Accept:'application/json'};
 const tables=['profiles','orders','leads','customers','finance_applications','organizations','organization_members','audit_events','company_settings','departure_cities','order_receivables'];
 const probes=[]; for(const t of tables){ const r=await fetch(base+'/'+t+'?select=*&limit=1',{headers:h}); const body=await r.text(); probes.push({t,status:r.status,body:body.slice(0,220)}); }
 const rpcs=['resolve_login_identifier','get_current_auth_context']; const rpcRes=[]; for(const fn of rpcs){const r=await fetch(base+'/rpc/'+fn,{method:'POST',headers:{...h,'Content-Type':'application/json'},body:JSON.stringify(fn==='resolve_login_identifier'?{p_identifier:'admin_55'}:{})}); rpcRes.push({fn,status:r.status,body:(await r.text()).slice(0,220)});}
 return {probes,rpcRes};
},apikey);
console.log('PROBES',JSON.stringify(out.probes,null,1)); console.log('RPCS',JSON.stringify(out.rpcRes));
await browser.close();
