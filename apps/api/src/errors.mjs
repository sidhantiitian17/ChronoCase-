// Stable error bodies: { error: { code, message } }.
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const badRequest = msg => new HttpError(400, 'BAD_REQUEST', msg);
export const unauthorized = (msg = 'Sign in first') => new HttpError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'Your role cannot do this') => new HttpError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Not found') => new HttpError(404, 'NOT_FOUND', msg);
export const conflict = msg => new HttpError(409, 'CONFLICT', msg);
