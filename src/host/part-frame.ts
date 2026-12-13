// The editor requires a policy tied to this exact origin on every navigation
// of a code frame, including a navigation the part starts itself.
export function framePolicy(origin: string) {
  return `script-src ${origin} 'wasm-unsafe-eval'; worker-src ${origin} blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
}
