import { randomUUID } from 'node:crypto';
import { createClient } from './api/client/index.ts';
import { IDEMPOTENT } from './api/idempotent.gen.ts';
import { SellerApi } from './api/sdk.gen.ts';
import type { ClientConfig } from './client-config.ts';
import { transport } from './transport.ts';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

const LANGUAGE_HEADER = 'Accept-Language';

export class SellerApiClient extends SellerApi {
  readonly config: ClientConfig;

  constructor(config: ClientConfig) {
    const client = createClient({
      auth: config.key,
      baseUrl: config.url.replace(/\/+$/, ''),
      fetch: transport(config),
      throwOnError: true,
    });
    // OTO-CLI-0167
    client.interceptors.request.use((request, options) => {
      if (IDEMPOTENT.has(`${request.method} ${options.url}`) && !request.headers.has(IDEMPOTENCY_HEADER)) {
        request.headers.set(IDEMPOTENCY_HEADER, randomUUID());
      }
      if (config.language !== undefined && !request.headers.has(LANGUAGE_HEADER)) {
        request.headers.set(LANGUAGE_HEADER, config.language);
      }
      return request;
    });
    super({ client });
    this.config = config;
  }
}
