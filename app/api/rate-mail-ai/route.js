import {createRateMailAIHandler} from '../../../lib/reader-ai/rate-mail-server.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
export const POST=createRateMailAIHandler();
