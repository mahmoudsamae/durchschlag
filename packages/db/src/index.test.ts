import { describe, expect, it } from 'vitest';

import * as api from './index.js';

describe('@durchschlag/db public API', () => {
  it('exposes withTenant and the invoice repository', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'APP_ROLE',
        'DEMO_MASTER_DATA',
        'DEMO_TENANT_ID',
        'DEMO_TENANT_NAME',
        'DEMO_USER_EMAIL',
        'DEMO_USER_ID',
        'InvalidMasterDataError',
        'acceptInvite',
        'changeRole',
        'createInvite',
        'createMailDb',
        'createTenant',
        'getMasterData',
        'hashToken',
        'isLastOwnerError',
        'isTokenShaped',
        'leaveCompany',
        'myTenants',
        'newToken',
        'paymentAudit',
        'pendingInvites',
        'removeMember',
        'requestLogin',
        'resendInvite',
        'resolveSession',
        'revokeAllSessions',
        'revokeSession',
        'saveMasterData',
        'sharedDb',
        'signIn',
        'switchSession',
        'team',
        'withdrawInvite',
        'InvalidDraftError',
        'MIGRATOR_ROLE',
        'PACKAGE_NAME',
        'WORKER_ROLE',
        'closeDb',
        'convertDedupeKey',
        'createIntakeInvoice',
        'createDb',
        'createWorkerDb',
        'enqueueExtract',
        'enqueueJob',
        'findAiCall',
        'insertAiCall',
        'listAiCalls',
        'monthUsage',
        'reserveAi',
        'settleAi',
        'findTemplate',
        'insertExtraction',
        'intakeInvoiceOf',
        'latestExtraction',
        'saveTemplate',
        'setInvoiceExtraction',
        'finalizeInvoice',
        'getIntakeStatus',
        'getInvoice',
        'insertInvoice',
        'readDocument',
        'readJob',
        'registerDocument',
        'setInvoiceStatus',
        'withTenant',
      ].sort(),
    );
  });

  it('exports no pool, client, migration or bootstrap function', () => {
    for (const name of Object.keys(api)) {
      expect(name).not.toMatch(/pool|client|migrat(e|ion)|bootstrap|admin/i);
    }
  });

  it('withTenant on the shared handle refuses to run without DATABASE_URL', () => {
    const saved = process.env['DATABASE_URL'];
    delete process.env['DATABASE_URL'];
    try {
      expect(() =>
        api.withTenant(
          {
            tenantId: '00000000-0000-4000-8000-000000000000',
            userId: '00000000-0000-4000-8000-000000000001',
          },
          () => Promise.resolve(1),
        ),
      ).toThrow(/DATABASE_URL is not set/);
    } finally {
      if (saved !== undefined) process.env['DATABASE_URL'] = saved;
    }
  });
});
