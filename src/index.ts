// Client
export { WasapiClient } from './client/WasapiClient';

// Models
export { ApiCall } from './models/ApiCall';
export { ApiResponse } from './models/ApiResponse';
export type { HttpMethod, RequestConfig, ClientConfig, CallOptions } from './models/types';

// Decorators
export { GET, POST, PUT, DELETE, PATCH, HTTP } from './decorators/http';

// Collections
export { ResponsePair } from './collections/ResponsePair';

// Exceptions
export { FailedCallException } from './exceptions/FailedCallException';
export { WasapiException } from './exceptions/WasapiException';

// Logger
export { log, createLogger } from './logger/Logger';

// Exchanges (raw request/response records for listeners)
export { addExchangeListener, getCallId } from './models/ApiExchange';
export type { ApiExchange, ExchangeListener } from './models/ApiExchange';
