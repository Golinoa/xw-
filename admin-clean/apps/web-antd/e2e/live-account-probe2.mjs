import { chromium } from 'playwright';
const candidates=['admin_55','admin_55@example.test','staff@example.test'];
const browser=await chromium.launch({headless:true,channel:'chrome'});
const page=await browser.newPage({viewport:{width:1440,height:900}});
let apikey='';
page.on('request',r=>{ if(!apikey && r.url().includes('supabase.co')) apikey=r.headers().apikey||''; });
await page.goto('https://udone-oms-production.qq151536422.workers.dev/',{waitUntil:'networkidle',timeout:60_000});
await page.getByPlaceholder('用户名或手机号').fill('admin_55');
await page.getByPlaceholder('请输入密码').fill('fixture-password');
await page.getByRole('button',{name:'login'}).click();
await page.waitForTimeout(2500);
console.log('APIKEY_LEN '+apikey.length);
const out=await page.evaluate(async ({apikey,candidates})=>{
 const url='https://uxshseqgleiqyopnmomt.supabase.co';
 const variants=[
  {name:'apikey',headers:{apikey,Authorization:'Bearer '+apikey,'Content-Type':'application/json'}},
  {name:'onlyapikey',headers:{apikey,'Content-Type':'application/json'}},
 ];
 const res=[];
 for(const v of variants){
  for(const id of candidates){
   let rpc=''; try{const r=await fetch(url+'/rest/v1/rpc/resolve_login_identifier',{method:'POST',headers:v.headers,body:JSON.stringify({p_identifier:id})}); const t=await r.text(); rpc=r.status+':'+t.slice(0,500);}catch(error){rpc='ERR '+String(error);}
   res.push({variant:v.name,id,rpc});
  }
 }
 for(const email of ['admin_55@example.test','staff@example.test']){
  let auth=''; try{const r=await fetch(url+'/auth/v1/token?grant_type=password',{method:'POST',headers:variants[0].headers,body:JSON.stringify({email,password:'fixture-password'})}); const t=await r.text(); auth=r.status+':'+t.slice(0,300);}catch(error){auth='ERR '+String(error);}
  res.push({variant:'auth',id:email,auth});
 }
 return res;
},{apikey,candidates});
for(const x of out) console.log(JSON.stringify(x));
await browser.close();
