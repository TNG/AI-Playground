/**
 * The version a dev or e2e install of a backend must be at: one asked for this session, else
 * the user's pin, else the bundled one. Anything else is a leftover from an earlier branch.
 */
export function expectedBackendVersion<V>(versions: {
  requested: NonNullable<V> | null
  override: NonNullable<V> | undefined
  bundled: V
}): V {
  return versions.requested ?? versions.override ?? versions.bundled
}
