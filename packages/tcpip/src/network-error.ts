export type NetworkErrorCode =
  | 'ENETUNREACH'
  | 'EMSGSIZE'
  | 'ENETDOWN'
  | 'ENOBUFS'
  | 'ECONNREFUSED'
  | 'ECONNRESET'
  | 'ECONNABORTED'
  | 'ETIMEDOUT';

export class NetworkError extends Error {
  readonly code: NetworkErrorCode;

  constructor(code: NetworkErrorCode, message: string) {
    super(message);
    this.name = 'NetworkError';
    this.code = code;
  }
}
