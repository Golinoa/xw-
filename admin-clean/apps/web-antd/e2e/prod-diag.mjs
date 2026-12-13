import { chromium } from 'playwright';
const BASE = 'https://udone-oms-production.qq151536422.workers.dev';
const SUPA = 'https://uxshseqgleiqyopnmomt.supabase.co';
const ORG = '7c448f21-b953-4060-9f56-a7b6bceeffb0';
const PUBLISHABLE = 'sb_publishable_test_fixture';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
try {
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60_000 });
  await page.getByPlaceholder('用户名或手机号').fill('admin@udone.app');
  await page.getByPlaceholder('请输入密码').fill('Udone-gKmXJhK5g1VRz4!9');
  await page.getByRole('button', { name: 'login' }).click();
  await page.waitForTimeout(7000);
  const raw = await page.evaluate(() => sessionStorage.getItem('sb-uxshseqgleiqyopnmomt-auth-token'));
  const token = raw ? JSON.parse(raw).access_token : '';
  console.log('TOKEN_LEN', token.length);
  const publicKey = (await (await fetch(BASE + '/_app.config.js')).text()).match(/publishable[^"']*["']([^"']+)["']/i)?.[1] || PUBLISHABLE;
  console.log('PUBLISHABLE_KEY_HINT', publicKey.slice(0, 40));
  const res = await fetch(SUPA + '/rest/v1/rpc/get_role_permissions', {
    method: 'POST',
    headers: { 'apikey': publicKey, 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Organization-ID': ORG },
    body: JSON.stringify({ requested_organization_id: ORG }),
  });
  const body = await res.text();
  console.log('RPC_STATUS', res.status);
  console.log('RPC_BODY', body.slice(0, 2000));
} catch(error) { console.log('ERROR', String(error).slice(0,700)); }
finally { await browser.close(); }
