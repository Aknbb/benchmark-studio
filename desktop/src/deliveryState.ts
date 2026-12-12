import type {Delivery,Session} from './model';

// The panel's acknowledgement is independent of the portable .sent file.
// Cache only the confirmation for this exact session, never credentials or a ZIP.
const acknowledged=new Map<string,Delivery>();
// The UI and runner record their start times separately. The archive and .sent
// marker identify the same session by suite UUID across both views.
const key=(s:Session)=>'studio-delivery:'+s.suiteId;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function publishedRun(receipt?:Delivery, localFirst=''){
  if(!receipt?.publishedCount || receipt.publishedCount>receipt.count)return '';
  if(receipt.firstPublishedRunId && uuid.test(receipt.firstPublishedRunId))return receipt.firstPublishedRunId;
  // A count alone proves that a local member is public only for a fully published suite.
  return receipt.count===receipt.publishedCount && uuid.test(localFirst)?localFirst:'';
}

export function recordDelivery(session:Session,receipt:Delivery):Session{
  if(!session.suiteId)return {...session,sent:true,delivery:receipt};
  const id=key(session);
  acknowledged.set(id,receipt);
  try{
    // Keep refreshed visibility separate from the original upload receipt.
    if(!receipt.receiptSaved||session.sent){
      const {count,duplicate,publishedCount,firstPublishedRunId,destination,receiptSaved}=receipt;
      localStorage.setItem(id,JSON.stringify({count,duplicate,publishedCount,firstPublishedRunId,destination,receiptSaved}));
    }else localStorage.removeItem(id);
    localStorage.removeItem('studio-failed:'+session.suiteId);
  }catch{/* Keep the acknowledgement in memory when the local profile is read-only. */}
  return {...session,sent:true,delivery:receipt};
}

export function restoreDelivery(session:Session):Session{
  if(!session.archived||!session.suiteId||session.hasDeletedMeasurement)return session;
  const id=key(session);
  const cached=acknowledged.get(id);
  try{
    const data=cached||JSON.parse(localStorage.getItem(id)||'null');
    if(!data || !Number.isInteger(data.count)||data.count<1||data.count>4096||
       typeof data.destination!=='string'||!/^https?:\/\//i.test(data.destination))return session;
    const n=data.publishedCount;
    const delivery:Delivery={count:data.count,duplicate:data.duplicate===true,destination:data.destination,
      receiptSaved:data.receiptSaved===true,publishedCount:Number.isInteger(n)&&n>=0&&n<=data.count?n:null,
      firstPublishedRunId:typeof data.firstPublishedRunId==='string'?data.firstPublishedRunId:null};
    const native=session.delivery;
    if(native){
      if(!delivery.receiptSaved||native.destination!==delivery.destination||native.count!==delivery.count)return session;
      return {...session,delivery:{...native,publishedCount:delivery.publishedCount,firstPublishedRunId:delivery.firstPublishedRunId}};
    }
    acknowledged.set(id,delivery);
    return {...session,sent:true,delivery:{...delivery,receiptSaved:!!session.sent&&delivery.receiptSaved}};
  }catch{return session}
}

export function uploadOutcome(id:string){
  try{return localStorage.getItem('studio-failed:'+id)}catch{return null}
}

export function saveOutcome(id:string,error:string){
  const uncertain=['upload_timeout','unexpected_response','submission_failed'].includes(error.split(':')[0]);
  try{localStorage.setItem('studio-failed:'+id,uncertain?'unknown':'1')}catch{}
}

const waits=new Map<string,number>();
export function rememberWait(scope:string,seconds:number){
  const until=Date.now()+seconds*1000;
  if(!Number.isSafeInteger(seconds)||seconds<=0||!Number.isSafeInteger(until))return;
  waits.set(scope,until);
  try{localStorage.setItem('studio-wait:'+scope,String(until))}catch{}
}
export function secondsLeft(scope:string){
  const storageKey='studio-wait:'+scope;
  let until=waits.get(scope);
  if(!until){
    try{until=Number(localStorage.getItem(storageKey))}catch{return 0}
    if(!until||!Number.isSafeInteger(until))return 0;
    waits.set(scope,until);
  }
  const remaining=Math.ceil((until-Date.now())/1000);
  if(remaining>0)return remaining;
  waits.delete(scope);
  try{localStorage.removeItem(storageKey)}catch{}
  return 0;
}
