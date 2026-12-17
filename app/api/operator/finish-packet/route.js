import {after} from 'next/server';
import {finishPacketRequest} from './packet.js';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;

export function POST(request){
  // Register the same task with the server lifetime before the first await.
  // An interrupted connection must never start a second provider request.
  const work=finishPacketRequest(request);
  after(async()=>{await work;});
  return work;
}
