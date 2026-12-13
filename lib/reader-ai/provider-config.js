// Explicit provider selection. Default gateway behavior is preserved until an
// owner deliberately selects direct OpenAI; no silent paid-provider fallback.
const allowedOpenAI=new Set(['gpt-5.4-mini','gpt-5.4-mini-2026-03-17']);
export const DIRECT_OPENAI_URL='https://api.openai.com/v1/chat/completions';
export function directOpenAIConfiguration(env){
  if(!env.ROADREADY_AI_PROVIDER||env.ROADREADY_AI_PROVIDER==='gateway')return undefined;
  if(env.ROADREADY_AI_PROVIDER!=='openai')return null;
  if(env.READER_AI_ENABLED==='false')return null;
  const key=env.OPENAI_API_KEY,model=env.ROADREADY_OPENAI_MODEL||'gpt-5.4-mini';
  if(typeof key!=='string'||!/^sk-[A-Za-z0-9_-]{12,}$/.test(key)||!allowedOpenAI.has(model))return null;
  return {provider:'openai',endpoint:DIRECT_OPENAI_URL,key,model};
}
export function providerBodyOptions(config){
  return config?.provider==='openai'?{store:false,reasoning_effort:'none'}:{};
}
