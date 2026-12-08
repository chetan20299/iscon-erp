/** An expected problem whose message is safe and helpful to show the user as-is. */
export class UserError extends Error {}

/** Postgres unique-violation check. */
export const isUniqueViolation = (e: unknown, constraint?: string) =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505' &&
  (!constraint || (e as { constraint_name?: string }).constraint_name === constraint);

/** The database refused a row dated on or before the business's lock date (migration 0017, lock_date_guard). */
export const DATE_LOCKED_MESSAGE = 'This date is locked; ask head office.';
export const isDateLocked = (e: unknown) => e instanceof Error && e.message === 'DATE_LOCKED';
