import {relayDraftCostsHandler} from '../../../../lib/rr-lease/relay-draft-costs-api.js';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const handler=relayDraftCostsHandler();
export const GET=handler;
export const POST=handler;
