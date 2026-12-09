const validIds=value=>Array.isArray(value) && value.length<=1000 && value.every(id=>typeof id==='string' && /^[0-9a-f-]{36}$/i.test(id));

// Only document IDs and selection choices are retained. Original bytes stay
// on the load; an interrupted email must resume its exact reviewed selection.
export function deliveryDraft(key){
  try{
    const value=JSON.parse(localStorage.getItem(key));
    if(value?.version===1 && validIds(value.excluded) && (value.reviewed===null || validIds(value.reviewed)))return value;
  }catch{}
  return {version:1,excluded:[],reviewed:null};
}

export function rememberDelivery(key,excluded,reviewed){
  try{
    localStorage.setItem(key,JSON.stringify({version:1,excluded:[...excluded],reviewed}));
    return true;
  }catch{return false;}
}
