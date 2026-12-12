'use client';

import ui from './pickupWizard.module.css';

const stages=['Stop','Files','Review','Finish'];
const simpleStages=[{name:'Check-in',step:1,index:0},{name:'Documents',step:2,index:1},{name:'Finish',step:4,index:3}];

// Existing internal step numbers and saved drafts stay compatible.
// Driver screens expose just the three operational stages.
export default function StopWizardSteps({label,step,blocked,onStep,complete=false,completedSteps,compact=false,place,loadNumber}){
  const items=compact?simpleStages:stages.map((name,index)=>({name,step:index+1,index}));
  const active=compact&&step>=3?4:step;
  return <>
    <header className={compact?ui.simpleHeader:undefined}>
      <div><strong>{label}</strong>{compact&&place&&<small>{place}</small>}</div>
      <small>Step {compact&&step>=3?3:step} of {compact?3:4}</small>
    </header>
    {compact&&loadNumber&&step===1&&<small className={ui.loadLabel}>Load #{loadNumber}</small>}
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
