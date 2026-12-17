// Windows is the strictest target a picked save path can land on: it rejects these
// characters outright, and its reserved device names (CON, NUL, …) even with an extension.
const FORBIDDEN = /[\u0000-\u001f<>:"/\\|?*]/g
const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i

/**
 * A name every platform accepts as a file name, keeping letters outside ASCII: only what
 * Windows forbids — `< > : " / \ | ? *`, control characters, trailing dots and spaces, and
 * the reserved device names — is replaced. Empty when the name was only those.
 */
export function windowsSafeFileName(name: string): string {
  const base = name.replace(FORBIDDEN, '_').replace(/[ .]+$/u, '')
  return RESERVED.test(base) ? `_${base}` : base
}
