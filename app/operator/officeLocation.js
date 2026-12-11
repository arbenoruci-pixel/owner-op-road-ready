export function officeLocation(search) {
  const params=new URLSearchParams(search);
  return params.get('company')==='1'||params.has('invite');
}
