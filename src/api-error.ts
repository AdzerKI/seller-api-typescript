const TOO_MANY_REQUESTS = 429;

const CONFLICT = 409;

const SERVER_ERROR = 500;

const CONTENT_REJECTIONS = new Set([400, 413, 422]);

const REQUEST_IN_FLIGHT = 'IDEMPOTENCY_REQUEST_IN_FLIGHT';

export type Problem = {
  title?: string;
  detail?: string;
  status?: number;
  errors?: Record<string, unknown>;
  details?: Record<string, unknown>;
};

export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem;
  readonly headers: Headers;

  constructor(status: number, problem: Problem, headers: Headers) {
    super(`${status} ${problem.title ?? ''}`.trim());
    this.name = 'ApiError';
    this.status = status;
    this.problem = problem;
    this.headers = headers;
  }

  get transient(): boolean {
    return (
      this.status === TOO_MANY_REQUESTS ||
      this.status >= SERVER_ERROR ||
      (this.status === CONFLICT && this.problem.details?.['idempotencyKey'] === REQUEST_IN_FLIGHT)
    );
  }

  get invalid(): boolean {
    return CONTENT_REJECTIONS.has(this.status);
  }

  get reason(): string {
    const { errors, detail, title, details } = this.problem;
    const reasons = new Set(Object.values(errors ?? {}).filter((reason) => typeof reason === 'string'));
    const fields = Object.entries(details ?? {}).map(
      ([field, value]) => `${field}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
    );
    return [[...reasons].join('; ') || detail || title || String(this.status), fields.join('; ')]
      .filter((part) => part !== '')
      .join(' — ');
  }
}

export function decode(text: string): Record<string, unknown> {
  if (text === '') return {};
  try {
    const decoded: unknown = JSON.parse(text);
    return decoded !== null && typeof decoded === 'object' && !Array.isArray(decoded)
      ? (decoded as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
