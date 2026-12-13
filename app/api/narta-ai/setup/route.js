import {createNartaSetupHandler} from '../../../../lib/narta-ai/control.js';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=10;
export const GET=createNartaSetupHandler();
