import { chromium } from 'playwright';
const candidates = ['admin_55','admin_55@example.test','staff@example.test','admin','admin@example.com','温','管理员','13800138000','13900139000','13700137000','test@example.test','user@example.test','demo@example.test'];
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
let apikey='';
page.on('request', r => { if(!apikey && r.url().includes('supabase.co')) apikey = r.headers().apikey || String(r.headers().authorization||'').replace(/^Bearer\s+/i,''); });
await page.goto('https://udone-oms-production.qq151536422.workers.dev/', { waitUntil: 'networkidle', timeout: 60_000 });
await page.getByPlaceholder('用户名或手机号').fill('admin_55');
await page.getByPlaceholder('请输入密码').fill('fixture-password');
await page.getByRole('button', { name: 'login' }).click();
await page.waitForTimeout(3000);
if(!apikey){ console.log('NO_APIKEY'); await browser.close(); process.exit(0); }
console.log('APIKEY '+apikey.slice(0,12)+'...');
const out = await page.evaluate(async ({apikey,candidates}) => {
  const base='https://uxshseqgleiqyopnmomt.supabase.co';
  const h={ apikey, Authorization:'Bearer '+apikey, 'Content-Type':'application/json' };
  const res=[];
  for (const id of candidates) {
    let email=null; let rpcErr='';
    try { const r=await fetch(base+'/rest/v1/rpc/resolve_login_identifier',{method:'POST',headers:h,body:JSON.stringify({p_identifier:id})}); const t=await r.text(); if(r.ok && t && t!=='null'){ try{email=JSON.parse(t)}catch{email=t} } else if(!r.ok) rpcErr=r.status+':'+t.slice(0,120); } catch(error){ rpcErr=String(error); }
    let auth='';
    if(email){ try { const r=await fetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:h,body:JSON.stringify({email,password:'fixture-password'})}); const t=await r.text(); auth=r.status+':'+(r.ok ? t.slice(0,80) : t.slice(0,180)); } catch(error){ auth='ERR '+String(error); } }
    res.push({id,email,rpcErr,auth});
  }
  return res;
}, {apikey,candidates});
for(const x of out) console.log(JSON.stringify(x));
await browser.close();
