/**
 * Shared installs keep uv's cache inside the shared tree. A hardlink shares its
 * cache file's ACL, so only a cache under the folder's inheritable Users grant can
 * be linked into venvs every account maintains. `--no-cache` uses a temporary
 * cache outside that tree, so those runs copy.
 */
export function withSharedUvCache<T extends Record<string, string | undefined>>(
  env: T,
  sharedCacheDir: string | undefined,
  noCache = false,
): T {
  if (!sharedCacheDir) return env
  return { ...env, UV_CACHE_DIR: sharedCacheDir, UV_LINK_MODE: noCache ? 'copy' : 'hardlink' }
}
