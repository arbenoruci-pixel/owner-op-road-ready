import { handleDriverRate } from './worker.js';

Deno.serve((req: Request) => handleDriverRate(req, {
  getEnv: (key: string) => Deno.env.get(key),
  request: (url: string, options: RequestInit) =>
    fetch(url, {...options, signal: AbortSignal.timeout(20000)}),
}));
