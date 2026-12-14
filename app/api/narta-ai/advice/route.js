import {createNartaAdvisorHandler} from '../../../../lib/narta-ai/advisor-server.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=25;
export const POST=createNartaAdvisorHandler({env:()=>({
  ROADREADY_AI_PROVIDER:process.env.ROADREADY_AI_PROVIDER,
  READER_AI_ENABLED:process.env.READER_AI_ENABLED,
  OPENAI_API_KEY:process.env.OPENAI_API_KEY,
  ROADREADY_AI_CONTROL_TOKEN:process.env.ROADREADY_AI_CONTROL_TOKEN,
  ROADREADY_OPENAI_MODEL:process.env.ROADREADY_OPENAI_MODEL
})});
