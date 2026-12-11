/**
 * 本地开发 API 夹具：只服务 Vite dev 的 5320 代理目标。
 *
 * 目的不是替代真实后端，而是让「只开前端」的开发/e2e 不再把 /api 打穿代理，
 * 变成 502 + 全局 toast 刷屏。所有返回都用 @erp/contracts 的实际 schema 结构；
 * 真实服务端错误仍由页面自己处理，本夹具不吞错。
 */
import { createServer } from 'node:http';
import process from 'node:process';

const PORT = Number(process.env.PORT ?? 5320);
const ORG_ID = 'a0000000-0000-4000-8000-000000000001';
const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);

function monthRange() {
  const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));
  return { from: iso(from), to: iso(to) };
}

function paged(items) {
  return { items, total: items.length, page: 1, pageSize: 20 };
}

function report(query = {}) {
  const from = query.from ?? monthRange().from;
  const to = query.to ?? monthRange().to;
  return {
    dateField: 'createdAt',
    from,
    to,
    includeCancelled: false,
    overview: { orderCount: 0, receivableTotal: 0, payableTotal: 0, profit: 0 },
    finance: { confirmedIn: 0, pendingIn: 0, confirmedOut: 0, pendingOut: 0 },
    byStatus: {},
  };
}

function daily(from, to) {
  const days = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end && days.length < 366) {
    days.push({ date: iso(cursor), received: 0, paid: 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

const companySettings = {
  organizationId: ORG_ID,
  data: {
    companyName: 'Alpha Travel',
    approvalRules: { minApprovalSteps: 2, selfApproval: false },
    orderRules: { defaultOrderType: 'active', requireDeposit: false },
  },
  version: 1,
  updatedAt: null,
  updatedBy: null,
};

function json(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
  });
  response.end(JSON.stringify(body));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${PORT}`);
  // Vite proxy 的 target 含 /api、rewrite 又去掉 /api，最终到达这里的是
  // /api/company-settings；同时兼容直连无前缀，避免把 proxy 细节写死在夹具里。
  const path = url.pathname.replace(/^\/api/, '') || '/';
  const query = Object.fromEntries(url.searchParams.entries());

  if (request.method === 'GET' && path === '/company-settings') {
    return json(response, 200, companySettings);
  }
  if (request.method === 'GET' && path === '/customers') {
    return json(response, 200, paged([]));
  }
  if (request.method === 'GET' && path === '/customer-tags') {
    return json(response, 200, { tags: [] });
  }
  if (request.method === 'GET' && path === '/customer-sources') {
    return json(response, 200, { sources: [] });
  }
  if (request.method === 'GET' && path === '/reports/tenant') {
    return json(response, 200, report(query));
  }
  if (request.method === 'GET' && path === '/reports/suppliers') {
    return json(response, 200, { ...report(query), suppliers: [] });
  }
  if (request.method === 'GET' && path === '/dashboard/overview') {
    const from = query.from ?? monthRange().from;
    const to = query.to ?? monthRange().to;
    return json(response, 200, {
      dateField: 'createdAt', from, to, daily: daily(from, to), byStatus: [],
    });
  }
  if (request.method === 'GET' && path === '/finance-applications') {
    return json(response, 200, paged([]));
  }
  if (request.method === 'GET' && path === '/users') {
    return json(response, 200, paged([]));
  }
  if (request.method === 'GET' && path === '/roles') {
    return json(response, 200, { roles: [] });
  }
  if (request.method === 'GET' && path === '/approvals/flow') {
    return json(response, 200, {
      allowSelfApproval: false,
      allowWithdraw: true,
      steps: [{ permission: 'finance.approve', step: 1 }],
    });
  }
  if (request.method === 'GET' && path === '/audit-events') {
    return json(response, 200, paged([]));
  }
  if (request.method === 'GET' && path === '/notifications/unread-count') {
    return json(response, 200, { count: 0 });
  }
  if (request.method === 'GET' && path === '/me') {
    return json(response, 200, { memberships: [] });
  }

  return json(response, 404, {
    code: 'NOT_FOUND',
    message: 'Dev fixture has no handler for this route',
    path,
  });
});

server.listen(PORT, () => {
  console.log(`dev-api fixture listening on http://localhost:${PORT}`);
});
