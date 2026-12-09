const SENSITIVE_KEY_PATTERN =
  /^(authorization|cookie|set-cookie|driverphone|contactemail|drivername|coordinatorcontact|password|token|secret|apikey|api_key)$/i;

const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const INDIAN_PHONE_PATTERN = /(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g;

export const REDACTED_MARKER = '[REDACTED]';

export function redactPiiString(input: string): string {
  return input
    .replace(BEARER_PATTERN, `Bearer ${REDACTED_MARKER}`)
    .replace(EMAIL_PATTERN, REDACTED_MARKER)
    .replace(INDIAN_PHONE_PATTERN, REDACTED_MARKER);
}

export function redactPii<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value === 'string') {
    return redactPiiString(value) as T;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (seen.has(value)) {
    return '[CIRCULAR]' as T;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactPii(item, seen)) as T;
  }

  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(record)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = REDACTED_MARKER;
    } else {
      output[key] = redactPii(entry, seen);
    }
  }

  return output as T;
}
