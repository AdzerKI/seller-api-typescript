import { setTimeout as delay } from 'node:timers/promises';
import { ApiError, decode } from './api-error.ts';
import {
  DEFAULT_RETRY_SLEEP_MS,
  DEFAULT_RETRY_TIMES,
  DEFAULT_TIMEOUT_MS,
  type ClientConfig,
} from './client-config.ts';

const RETRY_AFTER_HEADER = 'Retry-After';

const MILLIS_PER_SECOND = 1000;

export function transport(config: ClientConfig): typeof fetch {
  const send = config.fetch ?? globalThis.fetch;
  const times = Math.max(1, config.retryTimes ?? DEFAULT_RETRY_TIMES);
  const sleep = config.retrySleepMs ?? DEFAULT_RETRY_SLEEP_MS;
  const timeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async (input, init) => {
    const request = new Request(input, init);
    const content = request.body === null ? {} : { body: await request.text() };
    const wait = (millis: number) => delay(millis, undefined, { signal: request.signal });
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await received(
          await send(request.url, {
            method: request.method,
            headers: request.headers,
            ...content,
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]),
          }),
        );
      } catch (failure) {
        if (attempt >= times || request.signal.aborted) throw failure;
        await wait(sleep);
        continue;
      }
      if (response.ok) return response;
      const error = new ApiError(response.status, decode(await response.text()), response.headers);
      if (attempt >= times || !error.transient) throw error;
      await wait(pause(response.headers, sleep));
    }
  };
}

async function received(response: Response): Promise<Response> {
  const content = await response.arrayBuffer();
  const { status, statusText, headers } = response;
  return new Response(content.byteLength === 0 ? null : content, { status, statusText, headers });
}

function pause(headers: Headers, sleep: number): number {
  const retryAfter = headers.get(RETRY_AFTER_HEADER);
  return retryAfter !== null && /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * MILLIS_PER_SECOND
    : sleep;
}
