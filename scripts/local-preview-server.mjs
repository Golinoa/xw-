// 本地预览服务：托管 admin-clean 的 dist，提供短账号登录 + 契约桩 API。
// 只用于本机查看界面，不连线上 Supabase，不写任何数据库。
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';

const DIST = 'D:/Coding/ERP/admin-clean/apps/web-antd/dist';
const FIXTURES = JSON.parse(readFileSync('D:/Coding/ERP/scripts/mock-fixtures.json', 'utf8'));
const ROWS = JSON.parse(readFileSync('D:/Coding/ERP/scripts/preview-rows.json', 'utf8'));
const PORT = Number(process.env.PREVIEW_PORT ?? 5306);

// 短账号：用户名即邮箱，本地唯一认可的登录凭据。
const DEMO = {
  email: 'dev@test.cn',
  password: '123456',
  userId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
};

const SESSION = {
  access_token: 'local-preview-token',
  token_type: 'bearer',
  expires_in: 3600,
  refresh_token: 'local-preview-refresh',
  user: {
    id: DEMO.userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: DEMO.email,
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    created_at: '2026-11-24T00:00:00.000Z',
  },
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

const NO_CACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...NO_CACHE });
  res.end(JSON.stringify(body));
}

function matchFixture(method, pathname) {
  const direct = `${method} ${pathname}`;
  if (FIXTURES[direct] !== undefined) return FIXTURES[direct];
  // 路径参数：/api/customers/:id → 用 fixtures 里的模板匹配
  for (const [key, value] of Object.entries(FIXTURES)) {
    const [m, template] = key.split(' ');
    if (m !== method || !template.includes(':')) continue;
    const re = new RegExp('^' + template.replaceAll(/:([A-Za-z0-9_]+)/g, '[^/]+') + '$');
    if (re.test(pathname)) return value;
  }
  return undefined;
}

function apiFixture(method, pathname) {
  // /api/me 必须带一个组织，否则登录后被判 no_membership 进不去。
  if (method === 'GET' && pathname === '/api/me') {
    return {
      userId: DEMO.userId,
      memberships: [{
        organizationId: DEMO.organizationId,
        organizationName: '演示公司',
        role: 'admin',
      }],
    };
  }
  // 未读数置 0，顶栏不显示假角标。
  if (method === 'GET' && pathname === '/api/notifications/unread-count') return { count: 0 };
  // 6 个新列表页注入一条契约合法的样例行，让页面能看到内容而不是空壳。
  // 样例行由 gen-preview-rows.mjs 从契约生成，字段与 schema 一致。
  if (method === 'GET') {
    const listKey = {
      '/api/orders': 'listOrders',
      '/api/leads': 'listLeads',
      '/api/receivables': 'listReceivables',
      '/api/payables': 'listPayables',
      '/api/finance-applications': 'listFinanceApplications',
      '/api/settlements': 'listSettlements',
    }[pathname];
    if (listKey && ROWS[listKey]) {
      return { items: [ROWS[listKey]], page: 1, pageSize: 15, total: 1 };
    }
    // 公海/漏斗：给个最小合法形状，统计卡片才有内容。
    if (pathname === '/api/leads/funnel') {
      return {
        convertedCustomers: 0, convertedOrders: 0,
        from: '2026-11-01', stages: {}, to: '2026-11-24', total: 1,
      };
    }
  }
  return matchFixture(method, pathname);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  // hash 路由下所有真实请求都是静态资源；路径穿越防护。
  const file = resolve(DIST, '.' + rel);
  if (file !== resolve(DIST) && !file.startsWith(resolve(DIST) + '\\')) { res.writeHead(403); res.end(); return; }
  if (!existsSync(file) || !statSync(file).isFile()) {
    // SPA 兜底：未知路径回 index.html（hash 路由下用不到，保险起见）
    const index = join(DIST, 'index.html');
    if (!existsSync(index)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME['.html'], ...NO_CACHE });
    res.end(readFileSync(index));
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', ...NO_CACHE });
  res.end(readFileSync(file));
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;
  const method = req.method;

  // Supabase Auth 兼容端点（前端 bundle 里的地址已换成本站同源）。
  if (pathname.startsWith('/auth/v1/')) {
    if (pathname === '/auth/v1/token' && method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch {}
        if (parsed.email === DEMO.email && parsed.password === DEMO.password) {
          sendJson(res, 200, SESSION);
        } else {
          sendJson(res, 400, { message: '邮箱或密码错误', code: 'invalid_grant' });
        }
      });
      return;
    }
    if (pathname === '/auth/v1/logout') { res.writeHead(204); res.end(); return; }
    if (pathname === '/auth/v1/user') { sendJson(res, 200, SESSION.user); return; }
    res.writeHead(404); res.end(); return;
  }

  if (pathname.startsWith('/api/')) {
    const body = apiFixture(method, pathname);
    if (body === undefined) { sendJson(res, 404, { code: 'NOT_FOUND', message: '桩缺失' }); return; }
    sendJson(res, 200, body);
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`本地预览已启动：http://127.0.0.1:${PORT}/`);
  console.log(`演示账号：${DEMO.email} / ${DEMO.password}`);
});
