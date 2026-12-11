'use client';

import ui from './pickupWizard.module.css';

const stages=['Stop','Files','Review','Finish'];

export default function StopWizardSteps({label,step,blocked,onStep,complete=false,completedSteps}){
  return <>
    <header><strong>{label}</strong><small>Step {step} of 4</small></header>
    <nav aria-label={label+' steps'} className={ui.steps}>
      {stages.map((name,index)=>{
        const number=index+1;
        const passed=Array.isArray(completedSteps)?completedSteps[index]===true:complete;
        return <button type="button" key={name} aria-label={'Step '+number+' · '+name+(passed?' · complete':'')}
          aria-current={step===number?'step':undefined} data-done={passed||undefined}
          disabled={blocked || number>=step} onClick={()=>onStep(number)}>
          <span aria-hidden="true">{passed?'✓':number}</span>{name}
        </button>;
      })}
    </nav>
  </>;
}
