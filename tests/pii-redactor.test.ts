import { describe, expect, it } from 'vitest';
import { redactPii, redactPiiString, REDACTED_MARKER } from '../server/utils/pii-redactor.ts';

describe('PII Redactor Utility', () => {
  it('masks Indian phone numbers, emails, and Bearer tokens in raw log strings', () => {
    const raw =
      'Dispatch contact +91 98470 11201 or 9847011202 via rahul.menon@deoc-wayanad.gov.in with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig';
    const cleaned = redactPiiString(raw);

    expect(cleaned).not.toContain('98470');
    expect(cleaned).not.toContain('rahul.menon@deoc-wayanad.gov.in');
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(cleaned).toContain(`Bearer ${REDACTED_MARKER}`);
    expect(cleaned).toContain(REDACTED_MARKER);
  });

  it('recursively masks sensitive keys and embedded PII across nested JSON objects', () => {
    const nested = {
      headers: {
        authorization: 'Bearer abc.def.ghi',
        cookie: 'aegis_access_token=xyz',
      },
      fleet: [
        {
          id: 'VEH-01',
          driverName: 'Rajesh Nair',
          driverPhone: '+91 98470 11201',
          notes: 'Call driver at +91-9847011201 or email ops.lead@example.org',
        },
      ],
      warehouse: {
        contactEmail: 'hub.coord@deoc.gov.in',
      },
    };

    const sanitized = redactPii(nested);

    expect(sanitized.headers.authorization).toBe(REDACTED_MARKER);
    expect(sanitized.headers.cookie).toBe(REDACTED_MARKER);
    expect(sanitized.fleet[0]?.driverName).toBe(REDACTED_MARKER);
    expect(sanitized.fleet[0]?.driverPhone).toBe(REDACTED_MARKER);
    expect(sanitized.fleet[0]?.notes).not.toContain('9847011201');
    expect(sanitized.fleet[0]?.notes).not.toContain('ops.lead@example.org');
    expect(sanitized.warehouse.contactEmail).toBe(REDACTED_MARKER);
  });
});
