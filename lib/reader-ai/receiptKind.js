// The visual service calls a generic receipt "receipt". The source reader and
// the existing expense writer use the same canonical folder, "other_expense".
export const coreKindForVisual = kind => kind==='receipt'?'other_expense':kind;
export const visualKindForCore = kind => kind==='other_expense'?'receipt':kind;
