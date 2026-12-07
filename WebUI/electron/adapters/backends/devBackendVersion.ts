/**
 * The version a dev or e2e install of a backend must be at: one asked for this session, else
 * the user's pin, else the bundled one. Anything else is a leftover from an earlier branch.
 */
export function expectedBackendVersion<T extends string | undefined>(versions: {
  requested: string | null
  override: string | undefined
  bundled: T
}): string | T {
  return versions.requested ?? versions.override ?? versions.bundled
}
