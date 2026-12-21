/**
 * Shared installs copy wheels into the tree: a hardlink or same-volume move keeps
 * the uv-cache ACL, so those files never inherit the folder grant. They also build
 * venvs only on the managed interpreter in the shared tree; `UV_NO_CONFIG` drops the
 * projects' own `python-preference`, and a system Python may be private to one account.
 */
export function withSharedUvEnv<T extends Record<string, string | undefined>>(
  env: T,
  shared: boolean,
): T {
  if (!shared) return env
  return { ...env, UV_LINK_MODE: 'copy', UV_PYTHON_PREFERENCE: 'only-managed' }
}
