/**
 * Shared installs keep uv's cache inside the shared tree. A hardlink shares its
 * cache file's ACL, so only a cache under the folder's inheritable Users grant can
 * be linked into venvs every account maintains. Runs that must copy: `--no-cache`
 * (its temporary cache is in %TEMP%) and uv started by something other than the
 * app (ComfyUI-Manager), whose flags are unknown. Shared venvs are also built only
 * on the managed interpreter in the shared tree; `UV_NO_CONFIG` drops the
 * projects' own `python-preference`, and a system Python may be private to one account.
 */
export function withSharedUvEnv<T extends Record<string, string | undefined>>(
  env: T,
  sharedCacheDir: string | undefined,
  copy = false,
): T {
  if (!sharedCacheDir) return env
  return {
    ...env,
    UV_CACHE_DIR: sharedCacheDir,
    UV_LINK_MODE: copy ? 'copy' : 'hardlink',
    UV_PYTHON_PREFERENCE: 'only-managed',
  }
}
