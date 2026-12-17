import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticBrokerMail} from '../../supabase/functions/_shared/broker-thread-route.js';
import {nartaEnvelope,nartaOffice} from '../../supabase/functions/_shared/domain-mail.js';

const address=address=>({emailAddress:{address}});
const team='team@broker.test',agent='rep@broker.test',desk='desk@broker.test';
const driver='assigned@carrier.test',number='5082471';
const reply={
  id:'live-message',internetMessageId:'<live-message@broker.test>',conversationId:'live-load',
  subject:'Re: Load #5082471 | Loaded - pickup documents',isDraft:false,
  receivedDateTime:'2024-03-04T10:00:00Z',sender:address(agent),from:address(agent),
  toRecipients:[address(team),address(nartaOffice)],ccRecipients:[address(desk),address(driver)],
};

// Use the real header resolver and serializer. Mock only the signed-in mailbox
// and database. The snapshot remains pinned per event through all retries.
function fixture(event,driverEmail=driver){
  const ctx={loadId:'fixture-load',jobId:'fixture-'+event,event,recipient:team};
  const args={p_load_id:ctx.loadId,p_job_id:ctx.jobId,p_event:event,p_recipient:team,p_started_parts:0};
  let pinned,stored;
  const calls=[],requests=[];
  async function call(name,input){
    calls.push(name);
    switch(name){
      case 'rr_broker_auto_route_context':
        assert.deepEqual(input,args);
        return pinned||{mode:'resolve',ownerId:'office',brokerEmail:team,driverEmail,
          loadNumber:number,notBefore:'2024-03-01T00:00:00Z'};
      case 'rr_broker_watch_grant':
        return {sender:nartaOffice,subject:'mailbox',refresh:'mock',revision:1};
      case 'rr_broker_mail_route_store':
        assert.equal(input.p_load_id,ctx.loadId);
        assert.equal(input.p_load_number,number);
        assert.equal(input.p_broker,team);
        stored=input.p_thread?{mode:'thread',thread:input.p_thread}:{mode:'broker'};
        return true;
      case 'rr_broker_mail_route_snapshot':
        assert.deepEqual(input,args);
        pinned??=structuredClone(stored);
        return structuredClone(pinned);
      default:assert.fail('Unexpected RPC '+name);
    }
  }
  const deps={getEnv:()=> 'mock',request:async url=>{
    const u=new URL(url);
    requests.push(u.pathname);
    if(u.pathname.endsWith('/token'))return Response.json({access_token:'mock'});
    if(u.pathname.endsWith('/me'))return Response.json({id:'mailbox',mail:nartaOffice});
    if(u.searchParams.has('$search'))return Response.json({value:[reply]});
    if(u.pathname.endsWith('/live-message'))return Response.json({...reply,
      internetMessageHeaders:[{name:'Authentication-Results',value:'dmarc=pass'}]});
    assert.fail('Unexpected request '+u.pathname);
  }};
  const dispatch=async message=>nartaEnvelope(await automaticBrokerMail(call,{message},ctx,deps));
  return {ctx,dispatch,calls,requests};
}

for(const event of ['delivery_arrival','pod']){
  test(event+' retains the verified broker team, driver and office exactly once across a retry',async()=>{
    const {ctx,dispatch,calls,requests}=fixture(event);
    const pod=event==='pod';
    const header=pod?'X-RoadReady-Delivery-Review-Reference':'X-RoadReady-Broker-Arrival-Reference';
    const message={subject:'Load #5082471',body:{contentType:'Text',content:pod?'Signed POD':'Arrived'},
      toRecipients:[address(team)],
      ...(pod&&{internetMessageHeaders:[{name:header,value:ctx.jobId}],
        attachments:[{name:'signed.pdf',contentType:'application/pdf',contentBytes:'JVBERg=='}]})};
    const result=await dispatch(message);
    assert.deepEqual(result.to,[team,agent]);
    assert.deepEqual(result.cc,[desk,driver,nartaOffice]);
    assert.equal(result.bcc,undefined);
    assert.equal(result.subject,reply.subject);
    assert.deepEqual(result.headers,{[header]:ctx.jobId,'In-Reply-To':reply.internetMessageId,References:reply.internetMessageId});
    assert.equal(result.attachments?.length||0,pod?1:0);
    if(pod)assert.equal(result.attachments[0].content,'JVBERg==');
    const count=requests.length;
    calls.length=0;
    const retry=await dispatch({...message,ccRecipients:[driver.toUpperCase(),team,desk,nartaOffice].map(address)});
    assert.deepEqual(retry,result);
    assert.equal(requests.length,count);
    assert.deepEqual(calls,['rr_broker_auto_route_context','rr_broker_mail_route_snapshot']);
  });
}

test('a previous driver in a header cannot become a copy for the newly assigned driver',async()=>{
  const {dispatch}=fixture('delivery_arrival','new-driver@carrier.test');
  const result=await dispatch({subject:'Arrival at delivery',body:{contentType:'Text',content:'Arrived'},
    toRecipients:[address(team)]});
  assert.deepEqual(result.to,[team]);
  assert.deepEqual(result.cc,[nartaOffice]);
  assert.equal(result.headers?.['In-Reply-To'],undefined);
});
