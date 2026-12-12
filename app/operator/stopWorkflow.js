// Presentation of verified stop facts. This module never advances a stop or
// grants permission to send/finish; the existing server checks remain final.
export function deriveStopWorkflow(input={}) {
  const {kind='pickup',office=false,checkedIn,handled,done=false,fileState='loading',fileCount=0,
    hasRequiredFile=false,pendingFiles=0,mailStatus='checking',reviewed=false,needsClearance=false,
    unsentExtras=0,busy='',step=1,emailWaived=false}=input;
  const pickup=kind==='pickup',name=pickup?'Pickup':'Delivery',document=pickup?'BOL':'signed POD';
  const accepted=mailStatus==='accepted',manual=mailStatus==='manual',queued=mailStatus==='queued';
  const filesReady=fileState==='ready'&&hasRequiredFile&&pendingFiles===0;
  const emailReady=(accepted||manual||queued||emailWaived)&&unsentExtras===0;
  const rows=[
    {key:'handling',label:handled?(pickup?'Loading confirmed':'Unloading confirmed'):checkedIn?'Check-in saved':'Check-in pending',state:handled?'done':'pending'},
    {key:'files',label:fileState==='loading'?'Checking saved documents':fileState==='error'?'Saved documents need checking':
      pendingFiles>0?pendingFiles+' '+(pendingFiles===1?'file':'files')+' waiting to upload':
      !hasRequiredFile?'Add the '+document:fileCount+' '+(fileCount===1?'document':'documents')+' saved',
      state:fileState==='loading'?'working':filesReady?'done':fileState==='error'||pendingFiles>0?'attention':'pending'},
    {key:'email',label:emailWaived?'Finish without email confirmed':accepted?'Email accepted for sending':manual?'Email marked sent by driver':queued?'Reviewed email saved · Submission pending':
      mailStatus==='draft_ready'?'Unsent Hotmail draft · office must send':mailStatus==='returned'?'Email returned':mailStatus==='retry'?'Email needs retry':
      ['unknown','review','stale'].includes(mailStatus)?'Email status needs checking':
      mailStatus==='sending'?'Submitting email':mailStatus==='preparing'?'Preparing email':
      mailStatus==='checking'?'Checking email status':'Email pending',
      state:queued?'pending':emailReady?'done':['retry','returned','draft_ready','unknown','review','stale','unavailable','attachment_limit'].includes(mailStatus)?'attention':
        ['checking','preparing','sending'].includes(mailStatus)?'working':'pending'},
  ];
  if(needsClearance)rows.push({key:'clearance',label:'Broker release required',state:'pending'});
  let title=handled?(pickup?'Loaded · paperwork in progress':'Unloaded · paperwork in progress'):checkedIn?(pickup?'Loading in progress':'Unloading in progress'):'Check-in required';
  let detail='Your saved work stays with this stop.',next='',owner=office?'Office':'Driver',tone='pending';
  if(done){title=name+' complete';detail=queued?'Your progress and reviewed files are saved. Email submission updates automatically.':'Completion is recorded. Documents and email history remain available.';next='Review documents or continue to the next stop';tone='done';}
  else if(busy){next=busy;detail='Wait for confirmation before repeating this action.';tone='working';}
  else if(!checkedIn){next=office?'Waiting for the driver to confirm check-in':'Confirm check-in';owner='Driver';}
  else if(!handled){next=office?'Waiting for the driver to confirm '+(pickup?'loading':'unloading'):(pickup?'Confirm loading done':'Confirm unloading done');owner='Driver';}
  else if(pendingFiles>0){next='Resume or review the remaining uploads';detail='Phone-only files still need an upload acknowledgement.';tone='attention';}
  else if(fileState==='error'){next='Retry loading the saved documents';detail='The saved documents could not be verified.';tone='attention';}
  else if(fileState==='loading'){next='Checking saved documents…';tone='working';}
  else if(!hasRequiredFile){next='Add or select the '+document;detail='The required document must be saved before finishing.';tone='attention';}
  else if(unsentExtras>0){next='Review '+unsentExtras+' files outside the email receipt';detail='The existing submission covers the previously reviewed files.';owner='Office';tone='attention';}
  else if(!emailWaived&&['unknown','review','stale'].includes(mailStatus)){next='Check email status';detail='Verify the existing attempt before sending another copy.';tone='attention';}
  else if(mailStatus==='draft_ready'){next='Office must send the prepared Hotmail draft';detail='Signed originals are saved. No broker delivery has been confirmed.';owner='Office';tone='attention';}
  else if(mailStatus==='returned'){next='Review the returned email and prepare a resend';detail='The original documents remain saved.';owner='Office';tone='attention';}
  else if(!emailWaived&&mailStatus==='unavailable'){next='Ask the office to check the broker email';owner='Office';tone='attention';}
  else if(mailStatus==='attachment_limit'){next='Review the document packet size';detail='The original files remain available for office review.';owner='Office';tone='attention';}
  else if(!emailWaived&&['checking','preparing','sending'].includes(mailStatus)){next=mailStatus==='checking'?'Checking email status…':mailStatus==='preparing'?'Preparing email…':'Submitting email…';tone='working';}
  else if(emailReady&&needsClearance){title='Waiting for broker release';next=office?'Waiting for the driver’s broker-release confirmation':'Record broker approval when received';detail='Your documents are saved. This stop requires the broker’s release.';owner='Driver';}
  else if(emailReady){title=name+' confirmation pending';next=office?'Confirm '+name.toLowerCase()+' for driver':'Finish '+name.toLowerCase();detail=emailWaived?'Documents stay saved. Complete using your confirmed choice.':queued?'Your reviewed email is saved and will submit automatically.':'Use the existing email submission to complete this stop.';}
  else if(step===3){next='Check files, then continue to finish';detail='Review the selected documents and the broker address before continuing.';}
  else if(!reviewed||step<3){next='Review documents and the broker email';}
  else{next=mailStatus==='retry'?'Retry the reviewed email':pickup?(office?'Send reviewed files':'Send documents & finish pickup'):'Send POD & finish delivery';}
  return {title,detail,next,owner,tone,rows,
    completedSteps:[Boolean(done||(checkedIn&&handled)),filesReady,Boolean(filesReady&&reviewed),Boolean(done)]};
}
