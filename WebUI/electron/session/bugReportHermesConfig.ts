import fs from 'node:fs/promises'
import path from 'node:path'
import { parse, stringify } from 'yaml'

export const HERMES_CONFIG_ENTRY = 'hermes/config.yaml'

const SECRET_KEY = /key|token|secret|authorization|password/i
const REDACTED = '<redacted>'

/** What Hermes' web backend autodetection reads (`tools/web_tools.py`, `plugins/web/*`). */
const WEB_PROVIDER_ENV = new Set([
  'TAVILY_API_KEY',
  'TAVILY_BASE_URL',
  'PERPLEXITY_API_KEY',
  'PERPLEXITY_BASE_URL',
  'PERPLEXITY_GATEWAY_URL',
  'EXA_API_KEY',
  'PARALLEL_API_KEY',
  'PARALLEL_SEARCH_MODE',
  'KEENABLE_API_KEY',
  'FIRECRAWL_API_KEY',
  'FIRECRAWL_API_URL',
  'FIRECRAWL_GATEWAY_URL',
  'TOOL_GATEWAY_USER_TOKEN',
  'TOOL_GATEWAY_DOMAIN',
  'TOOL_GATEWAY_SCHEME',
  'SEARXNG_URL',
  'BRAVE_SEARCH_API_KEY',
  'XAI_API_KEY',
])
const PROXY_ENV = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'])

export type EnvironmentVariables = Record<string, string | undefined>
export type HermesEnvironmentNames = { webProviderEnv: string[]; proxyEnv: string[] }
export type HermesReportSource = { home: string; env: EnvironmentVariables }
export type HermesConfigEntry =
  { kind: 'included'; text: string } | { kind: 'omitted'; note: string }

function isSecretEntry(key: string, value: unknown): boolean {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return false
  return SECRET_KEY.test(key)
}

function homePattern(home: string): RegExp | null {
  const parts = home.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0) return null
  const escaped = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const leading = /^[\\/]/.test(home) ? '[\\\\/]' : ''
  return new RegExp(`${leading}${escaped.join('[\\\\/]+')}(?=[\\\\/]|$)`, 'gi')
}

function redactValue(value: unknown, home: RegExp | null): unknown {
  if (typeof value === 'string') return home ? value.replace(home, '~') : value
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, home))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        redactValue(key, home),
        isSecretEntry(key, entry) ? REDACTED : redactValue(entry, home),
      ]),
    )
  }
  return value
}

/** `config.yaml` with secrets and the home folder taken out, or null when it does not parse. */
export function redactHermesConfig(text: string, home: string): string | null {
  let config: unknown
  try {
    config = parse(text)
  } catch {
    return null
  }
  return stringify(redactValue(config, homePattern(home)))
}

/** Names of the set variables that steer Hermes' web backend or proxying; never their values. */
export function hermesEnvironmentNames(env: EnvironmentVariables): HermesEnvironmentNames {
  const set = Object.keys(env)
    .filter((name) => env[name])
    .sort()
  return {
    webProviderEnv: set.filter((name) => WEB_PROVIDER_ENV.has(name)),
    proxyEnv: set.filter((name) => PROXY_ENV.has(name.toUpperCase())),
  }
}

/** `.env` is never read: only `config.yaml`, redacted. */
export async function readHermesConfigEntry(
  hermesHome: string,
  userHome: string,
): Promise<HermesConfigEntry> {
  let text: string
  try {
    text = await fs.readFile(path.join(hermesHome, 'config.yaml'), 'utf8')
  } catch {
    return { kind: 'omitted', note: `${HERMES_CONFIG_ENTRY} was omitted: Hermes has none yet.` }
  }
  const redacted = redactHermesConfig(text, userHome)
  if (redacted === null) {
    return { kind: 'omitted', note: `${HERMES_CONFIG_ENTRY} was omitted: it could not be parsed.` }
  }
  return { kind: 'included', text: redacted }
}
