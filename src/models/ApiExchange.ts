import type { ApiResponse } from './ApiResponse';
import { createLogger } from '../logger/Logger';

/**
 * One request and what came back, as the client saw them. Emitted to exchange listeners after the
 * response settles (or the request fails), before `execute` resolves or rejects.
 *
 * The data is RAW: headers, bodies and URLs are exactly what was sent and received, secrets included.
 * Redact before writing it anywhere.
 */
export interface ApiExchange {
  /** Unique within the process, `${pid}-${counter}`. The same id `getCallId(response)` returns. */
  callId: string;
  /** ISO 8601 time the request was sent. */
  startedAt: string;
  durationMs: number;
  request: {
    method: string;
    /** Fully resolved, query included. */
    url: string;
    /** The path as passed to `execute`, with path params resolved. */
    path: string;
    query?: Record<string, unknown>;
    /** The headers actually sent, client defaults and the JSON content type included. */
    headers: Record<string, string>;
    /** The body before `JSON.stringify`; `'[form-data]'` for a FormData body. */
    body?: unknown;
  };
  response?: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    body: unknown;
    rawBody: string;
  };
  /** A network error or timeout. The listener is still called; `execute` then rejects. */
  error?: { name: string; message: string };
}

export type ExchangeListener = (exchange: ApiExchange) => void;

const debug = createLogger('exchange');
const globalListeners = new Set<ExchangeListener>();
const callIds = new WeakMap<object, string>();
let counter = 0;

/**
 * Listen to the exchanges of every client in the process. Returns the function that removes the listener.
 * A listener that throws is ignored: it never fails a request.
 */
export function addExchangeListener(listener: ExchangeListener): () => void {
  globalListeners.add(listener);
  return () => { globalListeners.delete(listener); };
}

/**
 * The call id of the exchange that produced this response, or `undefined` for a response that did not
 * come from `WasapiClient.execute`. The id is held outside the response: it does not show in
 * `JSON.stringify`, `Object.keys` or a deep-equality comparison.
 */
export function getCallId(response: ApiResponse<unknown>): string | undefined {
  if (response === null || typeof response !== 'object') return undefined;
  return callIds.get(response);
}

/** @internal */
export function nextCallId(): string {
  counter += 1;
  return `${process.pid}-${counter}`;
}

/** @internal */
export function stampCallId(response: object, callId: string): void {
  callIds.set(response, callId);
}

/** @internal Calls the client's listeners, then the process-wide ones; a throwing listener is logged and skipped. */
export function emitExchange(exchange: ApiExchange, clientListeners: Iterable<ExchangeListener>): void {
  for (const listener of [...clientListeners, ...globalListeners]) {
    try {
      listener(exchange);
    } catch (err) {
      debug('exchange listener threw (ignored): %s', err instanceof Error ? err.message : String(err));
    }
  }
}
