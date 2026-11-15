/**
 * Errors with a ready-to-show Russian text and an HTTP status. `route()` in lib/http.ts turns them into JSON responses,
 * so service code can throw `new UserError("Укажите причину")` instead of a bare Error (which would become a 500).
 */
export class NotFound extends Error {
  readonly httpStatus = 404;
}

/** A request that cannot be done in the current state (400 by default, 409 for conflicts, 422 for bad references). */
export class UserError extends Error {
  constructor(message: string, readonly httpStatus: 400 | 403 | 409 | 422 = 400, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}
