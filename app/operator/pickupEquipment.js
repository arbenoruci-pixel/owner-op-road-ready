// A driver reports the reading; the app never chooses or changes the reefer setpoint.
export function pickupEquipmentInput(equipment,raw=''){
  if(equipment==='dry_van')return {equipment,temperatureF:null};
  if(equipment!=='reefer')throw Error('Choose Reefer or Dry Van.');
  const text=String(raw??'').trim();
  if(!/^-?\d{1,3}(?:\.\d)?$/.test(text))throw Error('Enter the reefer display temperature in °F, including a minus sign if below zero.');
  const temperatureF=Number(text);
  if(!Number.isFinite(temperatureF)||temperatureF< -100||temperatureF>160)throw Error('Check the temperature and Fahrenheit units.');
  return {equipment,temperatureF};
}
export function pickupEquipmentResponse(data){
  if(!data||typeof data.editable!=='boolean'||typeof data.routeVersion!=='string'||typeof data.driverVersion!=='string')
    throw Error('Could not verify the pickup equipment record.');
  let record=null;
  if(data.record!=null){
    if(typeof data.record.id!=='string'||typeof data.record.recordedAt!=='string'||!Number.isFinite(Date.parse(data.record.recordedAt)))
      throw Error('Could not verify the saved reading.');
    const value=pickupEquipmentInput(data.record.equipment,data.record.temperatureF);
    if(value.temperatureF!==data.record.temperatureF)throw Error('Could not verify the saved temperature.');
    record={...value,id:data.record.id,recordedAt:data.record.recordedAt};
  }
  return {editable:data.editable,routeVersion:data.routeVersion,driverVersion:data.driverVersion,record};
}
export function pickupEquipmentLabel(record){
  if(!record)return 'Not recorded';
  return record.equipment==='reefer'?'Reefer · '+record.temperatureF+'°F':'Dry Van';
}
