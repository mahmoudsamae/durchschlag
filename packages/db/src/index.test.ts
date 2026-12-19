import { describe, expect, it } from 'vitest';

import * as api from './index.js';

describe('@durchschlag/db public API', () => {
  it('exposes withTenant and the invoice repository', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'APP_ROLE',
        'AUDIT_GENESIS_HASH',
        'DEMO_MASTER_DATA',
        'DEMO_TENANT_ID',
        'DEMO_TENANT_NAME',
        'DEMO_USER_EMAIL',
        'DEMO_USER_ID',
        'FINALIZE_REFUSALS',
        'FinalizeRefusedError',
        'InvalidDraftError',
        'InvalidMasterDataError',
        'MIGRATOR_ROLE',
        'PACKAGE_NAME',
        'WORKER_ROLE',
        'acceptInvite',
        'auditHead',
        'canonicalEvent',
        'canonicalPayload',
        'changeRole',
        'closeDb',
        'confirmReview',
        'convertDedupeKey',
        'createCorrection',
        'createDb',
        'createIntakeInvoice',
        'createInvite',
        'createMailDb',
        'createReissue',
        'createTenant',
        'createWorkerDb',
        'enqueueExtract',
        'enqueueJob',
        'finalizeInvoice',
        'finalizeRefusal',
        'findAiCall',
        'findTemplate',
        'getArtifact',
        'getIntakeStatus',
        'getInvoice',
        'getInvoiceLinks',
        'getMasterData',
        'getNumberRanges',
        'hashEvent',
        'hashToken',
        'insertAiCall',
        'insertArtifact',
        'insertExtraction',
        'insertInvoice',
        'intakeInvoiceOf',
        'isLastOwnerError',
        'isTokenShaped',
        'latestExtraction',
        'latestValidation',
        'leaveCompany',
        'listAiCalls',
        'listArtifacts',
        'listInvoiceAudit',
        'markSent',
        'monthUsage',
        'myTenants',
        'newToken',
        'paymentAudit',
        'peekNextNumber',
        'pendingInvites',
        'rangePrefix',
        'readAuditChain',
        'readDocument',
        'readJob',
        'readMasterForValidation',
        'recordDownload',
        'recordValidation',
        'registerDocument',
        'removeMember',
        'requestLogin',
        'resendInvite',
        'reserveAi',
        'resolveSession',
        'retryArtifacts',
        'retryValidation',
        'returnToReview',
        'revokeAllSessions',
        'revokeSession',
        'saveMasterData',
        'saveReviewDraft',
        'saveTemplate',
        'setArtifactsStatus',
        'setInvoiceExtraction',
        'setInvoiceStatus',
        'setRangePrefix',
        'setRangeStart',
        'settleAi',
        'settleValidation',
        'sharedDb',
        'signIn',
        'switchSession',
        'team',
        'verifyAuditChain',
        'verifyTenantAudit',
        'withTenant',
        'withdrawInvite',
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
