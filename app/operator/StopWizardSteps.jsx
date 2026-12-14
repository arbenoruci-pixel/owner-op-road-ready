'use client';

import ui from './pickupWizard.module.css';

const stages=['Stop','Files','Review','Finish'];
const simpleStages=[{name:'Check-in',step:1,index:0},{name:'Documents',step:2,index:1},{name:'Finish',step:4,index:3}];

// Existing internal step numbers and saved drafts stay compatible.
// Driver screens expose just the three operational stages.
export default function StopWizardSteps({label,number,step,blocked,onStep,complete=false,completedSteps,compact=false,place,loadNumber}){
  const items=compact?simpleStages:stages.map((name,index)=>({name,step:index+1,index}));
  const active=compact&&step>=3?4:step;
  return <>
    {compact?<header className={ui.simpleHeader}>
      <div className={ui.stopIdentity}>
        <span className={ui.stopMark} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 13v5l9 4 9-4v-5M3 13l9 4 9-4-5-2.3M3 13l5-2.3M12 17v5"/>
            <path d={label==='Pickup'?'M12 12V2M8 6l4-4 4 4':'M12 2v10M8 8l4 4 4-4'}/>
          </svg>
        </span>
        <div className={ui.stopTitle}>
          <strong>{label}{number?' '+number:''}</strong>
          {loadNumber&&<small className={ui.loadLabel}>Load #{loadNumber}</small>}
          {place&&<span className={ui.place}>{place}</span>}
        </div>
        <small className={ui.stageCount}>Step {step>=3?3:step} of 3</small>
      </div>
    </header>:<header><div><strong>{label}</strong></div><small>Step {step} of 4</small></header>}
    <nav aria-label={label+' steps'} className={ui.steps} data-compact={compact||undefined}>
      {items.map((item,index)=>{
        const passed=Array.isArray(completedSteps)?completedSteps[item.index]===true:complete;
        return <button type="button" key={item.name} aria-label={'Step '+(index+1)+' · '+item.name+(passed?' · complete':'')}
          aria-current={active===item.step?'step':undefined} data-done={passed||undefined}
          disabled={blocked || item.step>=active} onClick={()=>onStep(item.step)}>
          <span aria-hidden="true">{passed?'✓':index+1}</span>{item.name}
        </button>;
      })}
    </nav>
  </>;
}
