import { describe, expect, it } from 'vitest';

import { currentSubscription } from './gateway.js';
import { withRetry } from './retry.js';
import { PRODUCT_ID, setupStripe } from './setup.js';
import { createStripe, createStripeGateway } from './stripe.js';
import { fakeSubscription } from './testing.js';

// The real SDK over a scripted transport: what goes over the wire, and what happens on 429 and 5xx. No network.

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: URLSearchParams;
  readonly idempotencyKey: string | null;
}
type Reply = { status?: number; json: unknown; headers?: Record<string, string> };

function transport(answer: (request: Sent, n: number) => Reply) {
  const sent: Sent[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const request: Sent = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: new URLSearchParams(typeof init?.body === 'string' ? init.body : ''),
      idempotencyKey: headers.get('idempotency-key'),
    };
    sent.push(request);
    const r = answer(request, sent.length);
    return Promise.resolve(
      new Response(JSON.stringify(r.json), {
        status: r.status ?? 200,
        headers: { 'content-type': 'application/json', ...r.headers },
      }),
    );
  }) as typeof fetch;
  const slept: number[] = [];
  const retry = {
    sleep: (ms: number) => {
      slept.push(ms);
      return Promise.resolve();
    },
    random: () => 1,
  };
  return { sent, slept, options: { fetch: fetchImpl, retry } };
}
const list = (data: unknown[]) => ({ object: 'list', data, has_more: false, url: '/x' });
const KEY = 'sk_test_fake';
const failure = (type: string) => ({ error: { type, message: 'no' } });

describe('retries (AGENTS.md rule 9)', () => {
  it('retries 429 and 5xx with growing pauses, honours Retry-After, and repeats the idempotency key', async () => {
    const t = transport((_, n) =>
      n === 1
        ? { status: 429, json: failure('rate_limit_error') }
        : n === 2
          ? { status: 503, json: failure('api_error') }
          : n === 3
            ? { status: 429, json: failure('rate_limit_error'), headers: { 'retry-after': '3' } }
            : { json: { id: 'cus_1', object: 'customer' } },
    );
    const gateway = createStripeGateway(KEY, t.options);
    expect(await gateway.createCustomer({ tenantId: 't1', email: 'a@example.test' })).toBe('cus_1');
    expect(t.slept).toEqual([300, 600, 3000]);
    expect(new Set(t.sent.map((s) => s.idempotencyKey)).size).toBe(1);
    expect(t.sent[0]?.idempotencyKey).toMatch(/^customer-t1-[0-9a-f]{16}$/);
  });

  it('gives up after four attempts, and does not repeat a refusal', async () => {
    const down = transport(() => ({ status: 500, json: failure('api_error') }));
    await expect(createStripeGateway(KEY, down.options).snapshot('cus_1')).rejects.toThrow();
    expect(down.sent).toHaveLength(4);
    const no = transport(() => ({ status: 403, json: failure('invalid_request_error') }));
    await expect(createStripeGateway(KEY, no.options).snapshot('cus_1')).rejects.toThrow();
    expect(no.sent).toHaveLength(1);
  });

  it('passes other errors through at once', async () => {
    let n = 0;
    await expect(
      withRetry(() => {
        n += 1;
        return Promise.reject(new Error('bug'));
      }),
    ).rejects.toThrow('bug');
    expect(n).toBe(1);
  });
});

describe('what is sent to Stripe', () => {
  it('a customer: the address and the tenant id, nothing else', async () => {
    const t = transport(() => ({ json: { id: 'cus_1', object: 'customer' } }));
    await createStripeGateway(KEY, t.options).createCustomer({
      tenantId: 't1',
      email: 'a@example.test',
    });
    expect([...(t.sent[0]?.body ?? [])]).toEqual([
      ['email', 'a@example.test'],
      ['metadata[tenant_id]', 't1'],
    ]);
  });

  it('a Checkout in subscription mode that carries the tenant id everywhere', async () => {
    const t = transport((r) =>
      r.path === '/v1/prices'
        ? { json: list([{ id: 'price_1' }]) }
        : { json: { id: 'cs_1', url: 'https://checkout.stripe.com/x' } },
    );
    const url = await createStripeGateway(KEY, t.options).createCheckout({
      tenantId: 't1',
      customerId: 'cus_1',
      lookupKey: 'k',
      successUrl: 'https://app.example.test/ok',
      cancelUrl: 'https://app.example.test/no',
      locale: 'de',
    });
    expect(url).toBe('https://checkout.stripe.com/x');
    expect(Object.fromEntries(t.sent[1]?.body ?? [])).toEqual({
      mode: 'subscription',
      customer: 'cus_1',
      client_reference_id: 't1',
      'metadata[tenant_id]': 't1',
      'subscription_data[metadata][tenant_id]': 't1',
      'line_items[0][price]': 'price_1',
      'line_items[0][quantity]': '1',
      success_url: 'https://app.example.test/ok',
      cancel_url: 'https://app.example.test/no',
      locale: 'de',
    });
  });

  it('says so when the setup script has not run', async () => {
    const t = transport(() => ({ json: list([]) }));
    const gateway = createStripeGateway(KEY, t.options);
    await expect(
      gateway.createCheckout({
        tenantId: 't',
        customerId: 'c',
        lookupKey: 'k',
        successUrl: 'https://a.test',
        cancelUrl: 'https://a.test',
        locale: 'de',
      }),
    ).rejects.toMatchObject({ code: 'missing_setup' });
    await expect(
      gateway.createPortal({ customerId: 'c', returnUrl: 'https://a.test', locale: 'de' }),
    ).rejects.toMatchObject({ code: 'missing_setup' });
  });
});

describe('snapshot', () => {
  const customer = { id: 'cus_1', object: 'customer', metadata: { tenant_id: 't1' } };
  const subscription = {
    id: 'sub_1',
    object: 'subscription',
    status: 'active',
    created: 1_790_000_000,
    cancel_at: null,
    cancel_at_period_end: true,
    metadata: { tenant_id: 't1' },
    items: list([{ current_period_end: 1_792_000_000, price: { lookup_key: 'k' } }]),
  };

  it('reads every subscription of the customer, dead ones too', async () => {
    const t = transport((r) => ({
      json: r.path === '/v1/subscriptions' ? list([subscription]) : customer,
    }));
    const end = new Date(1_792_000_000_000);
    expect(await createStripeGateway(KEY, t.options).snapshot('cus_1')).toEqual({
      customerId: 'cus_1',
      tenantId: 't1',
      deleted: false,
      subscriptions: [
        {
          id: 'sub_1',
          tenantId: 't1',
          status: 'active',
          lookupKey: 'k',
          created: new Date(1_790_000_000_000),
          currentPeriodEnd: end,
          cancelAt: end,
        },
      ],
    });
    expect(t.sent[1]?.query.get('status')).toBe('all');
  });

  it('an unknown customer is null, a deleted one is marked, an unknown status is an error', async () => {
    const gone = transport(() => ({ status: 404, json: failure('invalid_request_error') }));
    expect(await createStripeGateway(KEY, gone.options).snapshot('cus_1')).toBeNull();
    const deleted = transport(() => ({ json: { id: 'cus_1', deleted: true } }));
    expect(await createStripeGateway(KEY, deleted.options).snapshot('cus_1')).toMatchObject({
      deleted: true,
    });
    const odd = transport((r) => ({
      json:
        r.path === '/v1/subscriptions'
          ? list([{ ...subscription, status: 'brand_new' }])
          : customer,
    }));
    await expect(createStripeGateway(KEY, odd.options).snapshot('cus_1')).rejects.toMatchObject({
      code: 'unknown_status',
    });
  });
});

describe('currentSubscription', () => {
  const old = fakeSubscription({
    tenantId: 't',
    id: 'sub_old',
    status: 'canceled',
    created: new Date('2026-12-20'),
  });
  const active = fakeSubscription({
    tenantId: 't',
    id: 'sub_new',
    created: new Date('2026-12-01'),
  });

  it('prefers the living one, even when a dead one is newer', () => {
    expect(currentSubscription([old, active])?.id).toBe('sub_new');
    expect(currentSubscription([active, old])?.id).toBe('sub_new');
  });
  it('prefers our price, then the newest; nothing is null', () => {
    const foreign = fakeSubscription({ tenantId: 't', id: 'sub_x', lookupKey: null });
    expect(currentSubscription([foreign, active])?.id).toBe('sub_new');
    const newer = fakeSubscription({ tenantId: 't', id: 'sub_2', created: new Date('2026-12-02') });
    expect(currentSubscription([active, newer])?.id).toBe('sub_2');
    expect(currentSubscription([])).toBeNull();
  });
});

describe('setup script', () => {
  it('creates product, price and portal once; the second run creates nothing', async () => {
    let product: unknown;
    let price: unknown;
    let portal: unknown;
    const t = transport((r) => {
      const body = Object.fromEntries(r.body);
      if (r.path === `/v1/products/${PRODUCT_ID}`)
        return product
          ? { json: product }
          : { status: 404, json: failure('invalid_request_error') };
      if (r.path === '/v1/products') return { json: (product = { id: body['id'] }) };
      if (r.path === '/v1/prices' && r.method === 'GET')
        return { json: list(price ? [price] : []) };
      if (r.path === '/v1/prices')
        return {
          json: (price = {
            id: 'price_1',
            lookup_key: body['lookup_key'],
            unit_amount: Number(body['unit_amount']),
            currency: body['currency'],
            recurring: { interval: body['recurring[interval]'] },
          }),
        };
      if (r.method === 'GET') return { json: list(portal ? [portal] : []) };
      expect(body['features[subscription_cancel][mode]']).toBe('at_period_end');
      return { json: (portal = { id: 'bpc_1', metadata: { app: 'durchschlag' } }) };
    });
    const stripe = createStripe(KEY, t.options);
    expect(await setupStripe(stripe, t.options.retry)).toEqual({
      product: 'created',
      price: 'created',
      portal: 'created',
    });
    expect(price).toMatchObject({
      unit_amount: 900,
      currency: 'eur',
      recurring: { interval: 'month' },
    });
    expect(await setupStripe(stripe, t.options.retry)).toEqual({
      product: 'exists',
      price: 'exists',
      portal: 'updated',
    });
    price = { ...(price as object), unit_amount: 1000 };
    await expect(setupStripe(stripe, t.options.retry)).rejects.toThrow('new lookup key');
  });
});
