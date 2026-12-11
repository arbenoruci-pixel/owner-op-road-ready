import { handleFuelImport } from './worker.js';
import { createMailRequest } from '../_shared/mail-request.js';

const deps = {getEnv: (key: string) => Deno.env.get(key), request: createMailRequest({timeoutMs: 25000})};
Deno.serve(request => handleFuelImport(request, deps));
