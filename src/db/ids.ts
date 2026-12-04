const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * IDs from customIds are untrusted (S3). Checking the shape first keeps a forged value from
 * reaching Postgres, which would reject it with an error instead of "not found".
 */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
