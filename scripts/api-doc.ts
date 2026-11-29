/**
 * Writes docs/API.md. The examples are real: this script runs the Hono app (the same code the browser demo runs) on
 * node:sqlite with the demo seed and a fixed clock, makes the requests, and pastes the answers in. Run: `npm run api-doc`.
 */
import { writeFileSync } from 'node:fs';
import { createServer } from '../src/server/bootstrap.ts';
import { openNodeSqlite } from '../src/server/db/nodeSqlite.ts';
import { seedDemo } from '../src/server/seed.ts';
import { DEMO_ACCOUNTS, DEMO_CUSTOMER } from '../src/shared/demoAccounts.ts';
import { ManualClock } from '../src/shared/time.ts';

const clock = new ManualClock(Date.UTC(2026, 10, 28, 7, 0, 0));
const { ctx, app } = createServer({
  db: openNodeSqlite(),
  clock,
  cfg: { scryptN: 1024 },
  cookieMode: 'bridge',
});
await seedDemo(ctx, clock);

const jars = { staff: new Map<string, string>(), customer: new Map<string, string>() };
const tokens = { staff: '', customer: '' };
async function call(
  who: 'staff' | 'customer',
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const jar = jars[who];
  const res = await app.request(`http://maji.local${path}`, {
    method,
    headers: {
      'x-maji-cookie': [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(method === 'GET'
        ? {}
        : {
            'x-requested-with': 'maji-pay',
            'content-type': 'application/json',
            'x-csrf-token': tokens[who],
          }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const set = res.headers.get('x-maji-set-cookie');
  if (set)
    for (const c of JSON.parse(`[${set}]`) as { name: string; value: string; maxAge: number }[]) {
      if (c.maxAge === 0) jar.delete(c.name);
      else jar.set(c.name, c.value);
    }
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const sections: string[] = [];
const doc = (
  title: string,
  request: string,
  res: { status: number; json: unknown },
  trim?: (j: unknown) => unknown,
) => {
  const shown = trim ? trim(res.json) : res.json;
  sections.push(
    `### ${title}\n\n\`\`\`\n${request}\n\`\`\`\n\nHTTP ${res.status}\n\n\`\`\`json\n${JSON.stringify(shown, null, 2)}\n\`\`\`\n`,
  );
};
const data = (j: unknown) => (j as { data: unknown }).data;

const login = await call('staff', 'POST', '/api/auth/login', {
  username: 'treasurer',
  pin: DEMO_ACCOUNTS[1].pin,
});
tokens.staff = (data(login.json) as { csrf: string }).csrf;
doc('Sign in (staff)', 'POST /api/auth/login\n{"username":"treasurer","pin":"<six digits>"}', login, (j) => ({
  data: { user: (data(j) as { user: unknown }).user, csrf: '<token>' },
}));

doc('The review list before billing', 'GET /api/review', await call('staff', 'GET', '/api/review'), (j) => {
  const d = data(j) as { items: unknown[]; routes: unknown[]; openCount: number; ready: boolean };
  return {
    data: {
      period: (d as unknown as { period: string }).period,
      openCount: d.openCount,
      ready: d.ready,
      routes: d.routes,
      items: d.items.slice(0, 1),
    },
  };
});

doc(
  'A reading below the last one is refused',
  'POST /api/readings\n{"meterId":1,"value":3}',
  await call('staff', 'POST', '/api/readings', { meterId: 1, value: 3 }),
);

doc('The dashboard (trimmed)', 'GET /api/dashboard', await call('staff', 'GET', '/api/dashboard'), (j) => {
  const d = data(j) as { period: string; figures: unknown; ageing: unknown; counts: unknown };
  return { data: { period: d.period, figures: d.figures, ageing: d.ageing, counts: d.counts } };
});

const bad = await call('customer', 'POST', '/api/customer/login', {
  account: DEMO_CUSTOMER.account,
  phone: '0700 000 999',
});
doc(
  'A wrong phone gets the same answer as a wrong account',
  `POST /api/customer/login\n{"account":"${DEMO_CUSTOMER.account}","phone":"0700 000 999"}`,
  bad,
);
const cl = await call('customer', 'POST', '/api/customer/login', {
  account: DEMO_CUSTOMER.account,
  phone: DEMO_CUSTOMER.phone,
});
tokens.customer = (data(cl.json) as { csrf: string }).csrf;
doc(
  'Open an account (customer)',
  `POST /api/customer/login\n{"account":"${DEMO_CUSTOMER.account}","phone":"<registered phone>"}`,
  cl,
  (j) => ({ data: { customer: (data(j) as { customer: unknown }).customer, csrf: '<token>' } }),
);
doc(
  'The customer’s overview (trimmed)',
  'GET /api/customer/overview',
  await call('customer', 'GET', '/api/customer/overview'),
  (j) => {
    const d = data(j) as { account: unknown; balance: number; overdue: number; bills: unknown[] };
    return {
      data: { account: d.account, balance: d.balance, overdue: d.overdue, bills: d.bills.slice(0, 2) },
    };
  },
);

const pay = await call('customer', 'POST', '/api/customer/payments', {
  amount: 300,
  phone: '0712 000 111',
  provider: 'simulator',
  createKey: 'doc-example-key-0001',
});
doc(
  'Start a payment (offline simulator; the reference sent to a gateway is the account number)',
  'POST /api/customer/payments\n{"amount":300,"phone":"0712 000 111","provider":"simulator","createKey":"doc-example-key-0001"}',
  pay,
);
const id = (data(pay.json) as { id: string }).id;
clock.advance(4_000);
doc(
  'Poll until the gateway says succeeded',
  `GET /api/customer/payments/${id}`,
  await call('customer', 'GET', `/api/customer/payments/${id}`),
);
doc(
  'The same create key returns the same request and sends nothing new',
  'POST /api/customer/payments (same createKey)',
  await call('customer', 'POST', '/api/customer/payments', {
    amount: 300,
    phone: '0712 000 111',
    provider: 'simulator',
    createKey: 'doc-example-key-0001',
  }),
);

const md = `# API

Generated by \`npm run api-doc\`: every example below was run against the real routes with the demo seed. All data is synthetic.
In the static demo these routes are answered inside the page; in a Node or Worker deployment they are the same Hono app.

- Base path \`/api\`. JSON in and out. Answers are \`{ "data": ... }\` or \`{ "error": { "code", "message", "field"? } }\`.
- Every state-changing request (anything but \`GET\`) must send \`X-Requested-With: maji-pay\` and the session's \`X-CSRF-Token\`.
- Money is whole KES integers; volumes are whole cubic metres; times are UTC epoch milliseconds; dates are \`YYYY-MM-DD\` in Nairobi; a billing period is \`YYYY-MM\`.
- Roles: **R** reader, **T** treasurer, **M** manager, **V** viewer (read only). Customer endpoints use a separate customer session.

| Endpoint | Roles | What it does |
|---|---|---|
| \`POST /api/auth/login\`, \`POST /api/auth/logout\`, \`GET /api/auth/session\` | any | PIN sign-in with lockout |
| \`GET /api/routes\`, \`GET /api/routes/:id/round\`, \`POST /api/routes/:id/submit\` | R T M | The meter round |
| \`POST /api/readings\`, \`POST /api/readings/estimate\`, \`POST /api/readings/replace-meter\` | R T M | Key a reading, estimate with a reason, record a meter replacement |
| \`POST /api/readings/correct\`, \`GET /api/review\`, \`POST /api/readings/:id/review\` | T M | Correct with a reason; decide on flagged readings |
| \`GET /api/production\`, \`POST /api/production\` | R T M | The source meter |
| \`POST /api/bills/run\`, \`GET /api/bills\`, \`GET /api/bills/:id\` | T M (read: V) | Make and read bills |
| \`GET /api/dashboard\`, \`GET /api/period\`, \`POST /api/period/close\` | T M V (close: M) | Dashboard, month close |
| \`GET /api/customers\`, \`GET /api/customers/:id\`, \`POST /api/customers\` | T M | Households |
| \`GET /api/customers/:id/export\`, \`POST /api/customers/:id/erase\`, \`POST /api/customers/:id/close\` | M | Privacy tools |
| \`PUT /api/tariff\` | M | A new tariff (validated: no gap, no overlap) |
| \`GET /api/payments\`, \`POST /api/imports\`, \`GET /api/exceptions\`, \`POST /api/exceptions/:id/resolve\\|park\\|dismiss\` | T M | Paybill statements and the exceptions queue |
| \`GET /api/adjustments\`, \`POST /api/adjustments\`, \`POST /api/adjustments/:id/decision\` | T M (decide: M) | Credits and corrections; the asker cannot decide |
| \`GET /api/disputes\`, \`POST /api/disputes\`, \`POST /api/disputes/:id/resolve\` | T M | Questions about a bill |
| \`GET /api/disconnections\`, \`POST /api/disconnections/:id/approve\\|defer\\|reconnect\` | T M (decide: M) | The list and the decisions |
| \`GET /api/faults\`, \`POST /api/faults\`, \`POST /api/faults/:id/resolve\` | R T M V (resolve: T M) | Reported problems |
| \`GET /api/audit\`, \`GET /api/ledger/verify\` | M (ledger: T M V) | Activity log and the books |
| \`POST /api/customer/login\`, \`GET /api/customer/overview\`, \`GET /api/customer/statement\` | customer | Account number and registered phone |
| \`POST /api/customer/payments\`, \`GET /api/customer/payments/:id\`, \`POST /api/customer/payments/:id/retry\` | customer | Start, poll and retry a prompt |
| \`GET /api/customer/bills/:id\`, \`GET /api/customer/receipts/:n\`, \`POST /api/customer/faults\`, \`POST /api/customer/disputes\` | customer | Own bills, receipts, reports and questions |

The role table is a test (\`tests/rbac.test.ts\`): every route the app declares must appear in it, a role not listed must get 403,
and a signed-out caller must get 401.

## Examples

${sections.join('\n')}`;
writeFileSync('docs/API.md', md);
console.log('docs/API.md written');
