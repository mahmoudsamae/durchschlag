/* global __ENV, open */
// Load test for k6 (ADR-0022): the invoice list, opening a review, and an upload, with small numbers. Started by
// load/run.mjs, which builds a throwaway installation for it. It refuses every host but this machine: never point it at
// a server.
import { check, fail, sleep } from 'k6';
import http from 'k6/http';

const BASE = __ENV.BASE_URL || '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(BASE))
  throw new Error(
    'BASE_URL must be http://127.0.0.1:<port>: this test never runs against a server',
  );

const headers = { Cookie: `__Host-durchschlag_session=${__ENV.SESSION}` };
// Fictitious invoice of the review demo.
const PDF = new Uint8Array(open('../public/demo/baeckerei.pdf', 'b'));

const constant = (exec, vus) => ({ executor: 'constant-vus', exec, vus, duration: '40s' });
export const options = {
  scenarios: {
    list: constant('list', 4),
    review: constant('review', 3),
    upload: constant('upload', 2),
  },
  summaryTrendStats: ['count', 'med', 'p(95)', 'max'],
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    'http_req_duration{name:list}': ['p(95)<5000'],
    'http_req_duration{name:review}': ['p(95)<5000'],
    'http_req_duration{name:upload}': ['p(95)<5000'],
    'http_req_duration{name:status}': ['p(95)<5000'],
  },
};

const get = (path, name) => http.get(`${BASE}${path}`, { headers, redirects: 0, tags: { name } });

/** Every file is different, or the server would answer "already uploaded". */
function send(name) {
  const mark = `\n% ${Date.now()}-${Math.random()}\n`;
  const body = new Uint8Array(PDF.length + mark.length);
  body.set(PDF);
  for (let i = 0; i < mark.length; i += 1) body[PDF.length + i] = mark.charCodeAt(i);
  const response = http.post(`${BASE}/api/invoices/uploads`, body.buffer, {
    headers: { ...headers, 'Content-Type': 'application/pdf', 'X-File-Name': 'last.pdf' },
    tags: { name },
  });
  check(response, { 'upload accepted': (r) => r.status === 202 && r.json('duplicate') === false });
  return response.status === 202 ? response.json('documentId') : null;
}

/** Asks until the invoice of an upload can be reviewed. */
function reviewable(documentId, name) {
  for (let i = 0; i < 120; i += 1) {
    const status = get(`/api/invoices/uploads/${documentId}`, name);
    if (status.status === 200 && status.json('stage') === 'ready') return status.json('invoiceId');
    sleep(0.5);
  }
  return null;
}

export function setup() {
  const invoice = reviewable(send('setup'), 'setup');
  if (!invoice) fail('the first upload never became reviewable: is the worker running?');
  return { invoice };
}

export function list() {
  const r = get('/invoices', 'list');
  check(r, { 'list shown': (x) => x.status === 200 && x.body.includes('Listenkunde') });
  sleep(1);
}

export function review({ invoice }) {
  const r = get(`/invoices/${invoice}/review`, 'review');
  check(r, { 'review shown': (x) => x.status === 200 && x.body.includes('data-tour="check"') });
  sleep(1);
}

export function upload() {
  const id = send('upload');
  if (id) check(reviewable(id, 'status'), { 'upload became reviewable': (x) => x !== null });
  sleep(1);
}
