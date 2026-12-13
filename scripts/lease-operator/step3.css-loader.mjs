// Node's ESM test runner requires the explicit file suffix for Next's
// public dynamic entry. Next's own bundler resolves the original import.
// Keep the compatibility shim restricted to tests.
export async function resolve(specifier,context,nextResolve){
  return nextResolve(specifier==='next/dynamic'?'next/dynamic.js':specifier,context);
}
export async function load(url,context,nextLoad){if(url.endsWith('.css'))return {format:'module',source:'export default {};',shortCircuit:true};return nextLoad(url,context)}
