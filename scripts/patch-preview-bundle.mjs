// 把构建产物里写死的线上 Supabase 地址换成本地 mock（同源），并给入口脚本加缓存破坏参数。
// 构建后哈希会变，所以按文件名前缀 glob 匹配，不写死哈希。
import { copyFileSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';

const DIST = 'D:/Coding/ERP/admin-clean/apps/web-antd/dist';
const ONLINE = 'https://uxshseqgleiqyopnmomt.supabase.co';
const LOCAL = 'http://127.0.0.1:5306';
const ONLINE_KEY = 'sb_publishable_22m4j3tIVchyv58xWNeTNA_H8r7LAla';
const LOCAL_KEY = 'local-preview-anon-key';

const jsDir = `${DIST}/js`;
const targets = readdirSync(jsDir)
  .filter((name) => /^(login|store)-.*\.js$/.test(name))
  .map((name) => `${jsDir}/${name}`)
  .filter((file) => readFileSync(file, 'utf8').includes(ONLINE));

if (targets.length === 0) {
  console.error('未找到含线上 Supabase 地址的 login/store bundle，patch 未生效');
  process.exit(1);
}

for (const file of targets) {
  if (!existsSync(file + '.preview-bak')) copyFileSync(file, file + '.preview-bak');
  let content = readFileSync(file, 'utf8');
  const count = content.split(ONLINE).length - 1;
  content = content.split(ONLINE).join(LOCAL).split(ONLINE_KEY).join(LOCAL_KEY);
  writeFileSync(file, content);
  console.log(file.split('/').pop(), 'replaced', count);
}

// 入口脚本加时间戳，避免浏览器用缓存的旧 bundle。
const indexPath = `${DIST}/index.html`;
if (!existsSync(indexPath + '.preview-bak')) copyFileSync(indexPath, indexPath + '.preview-bak');
const pv = Date.now();
const html = readFileSync(indexPath, 'utf8').replace(
  /(src="\/jse\/index-[^"?]+\.js)(\?pv=\d+)?(")/,
  `$1?pv=${pv}$3`,
);
writeFileSync(indexPath, html);
console.log('index.html pv =', pv, html.includes(`?pv=${pv}`) ? 'ok' : 'FAILED');
