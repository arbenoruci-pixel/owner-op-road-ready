const portal='https://owner-op-road-ready.vercel.app';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const messages={
  invalid_request:'Check the invitation link, email and activation code.',
  invalid_or_expired_code:'This activation code is invalid, expired or already used. Ask the company owner for a new code.',
  activation_not_available_for_account:'This account cannot use a new activation code. Use your existing password or contact the company owner.',
  activation_not_allowed:'This company invitation is no longer available. Contact the company owner.',
  activation_rate_limited:'Please wait before trying another activation code.',
  password_length:'Use a password with at least 12 characters and no more than 72 UTF-8 bytes.',
  activation_unavailable:'Activation is temporarily unavailable. Try again or contact the company owner.',
};
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store',Pragma:'no-cache','Referrer-Policy':'no-referrer'}});
export async function readActivationJson(request){
  if(!request.headers.get('content-type')?.startsWith('application/json'))throw Error('invalid_request');
  const reader=request.body?.getReader();if(!reader)throw Error('invalid_request');
  let size=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>4096){await reader.cancel();throw Error('invalid_request');}chunks.push(value);}
    return JSON.parse(await new Blob(chunks).text());
  }finally{reader.releaseLock();}
}
export function companyActivationHandler(config,{request:send=fetch}={}){
  return async request=>{
    try{
      const origin=request.headers.get('origin');
      if(origin&&origin!==portal)return reply({error:messages.activation_not_allowed},403);
      const body=await readActivationJson(request);
      if(!body||Array.isArray(body)||Object.keys(body).some(key=>!['inviteId','email','code','password'].includes(key))||
        !uuid.test(body.inviteId)||typeof body.email!=='string'||body.email.length>254||
        typeof body.code!=='string'||body.code.length>40||typeof body.password!=='string')
        return reply({error:messages.invalid_request},400);
      if(config.url!=='https://ghwkcgczuwctzxsxmqzx.supabase.co'||!config.key)return reply({error:messages.activation_unavailable},503);
      const response=await send(config.url+'/functions/v1/rr-company-activation',{method:'POST',
        headers:{apikey:config.key,'Content-Type':'application/json'},
        body:JSON.stringify({action:'redeem',...body}),cache:'no-store'});
      const result=await response.json().catch(()=>null);
      if(!response.ok){const status=[400,401,403,409,429].includes(response.status)?response.status:503;
        return reply({error:messages[result?.error]||messages.activation_unavailable},status);}
      if(typeof result?.session?.access_token!=='string'||!result.session.access_token||
        typeof result.session.refresh_token!=='string'||!result.session.refresh_token||typeof result.needsPasswordSetup!=='boolean')
        return reply({error:messages.activation_unavailable},503);
      return reply({session:{access_token:result.session.access_token,refresh_token:result.session.refresh_token},
        needsPasswordSetup:result.needsPasswordSetup});
    }catch(error){return reply({error:error?.message==='invalid_request'?messages.invalid_request:messages.activation_unavailable},
      error?.message==='invalid_request'?400:503);}
  };
}

export const activationErrorMessage=code=>messages[code]||messages.activation_unavailable;
