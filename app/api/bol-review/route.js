import {createBolReviewHandler} from '../../../lib/narta-ai/bol-review-server.js';

export const runtime='nodejs';
export const maxDuration=60;
export const POST=createBolReviewHandler();
