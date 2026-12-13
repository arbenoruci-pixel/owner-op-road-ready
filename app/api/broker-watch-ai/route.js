import {createBrokerWatchAIHandler} from '../../../lib/broker-requirements/watch-ai-server.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=createBrokerWatchAIHandler();
