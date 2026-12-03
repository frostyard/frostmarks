// The errors the background reports to the options page and the popup. The
// code stays stable for tests and for the page's choice of message.
export type ServiceErrorCode =
  | "address"
  | "needs-permission"
  | "register-failed"
  | "signin-cancelled"
  | "state-mismatch"
  | "invalid-client"
  | "token-failed"
  | "signin-required"
  | "refresh-refused"
  | "session-failed"
  | "not-sure"
  | "tool"
  | "gateway"
  | "stale"
  | "client-replaced";

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly status?: number;

  constructor(code: ServiceErrorCode, message: string, status?: number) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.status = status;
  }
}
