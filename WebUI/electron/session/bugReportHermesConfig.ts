import fs from 'node:fs/promises'
import path from 'node:path'
import { parse, stringify } from 'yaml'
import { CYCLIC_VALUE, homeScrubber, mapStrings } from './bugReportText'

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

// Plural "tokens" counts them (max_tokens); singular "token" is a credential.
const TOKEN_COUNT_KEY = /tokens$|token_(limit|budget|count)$/i

function isSecretEntry(key: string, value: unknown): boolean {
  if (typeof value === 'boolean' || value === null) return false
  if (typeof value === 'number' && TOKEN_COUNT_KEY.test(key)) return false
  return SECRET_KEY.test(key)
}

const SECRET_FLAG = /^--?[\w-]*(key|token|secret|password|auth)[\w-]*$/i
const SECRET_FLAG_WITH_VALUE = /^(--?[\w-]*(?:key|token|secret|password|auth)[\w-]*=).+$/i
const URL_CREDENTIALS = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/@]+@/gi
const SECRET_QUERY = /([?&][\w-]*(?:key|token|secret|password|auth)[\w-]*=)[^&#\s]+/gi
const AUTH_SCHEME = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g
const TOKEN_SHAPE =
  /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|hf_\w{20,}|xox[abposr]-[\w-]{10,}|AKIA[\dA-Z]{16}|tvly-[\w-]{10,})/g

function withoutInlineSecrets(text: string): string {
  return text
    .replace(SECRET_FLAG_WITH_VALUE, `$1${REDACTED}`)
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(SECRET_QUERY, `$1${REDACTED}`)
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(TOKEN_SHAPE, REDACTED)
}

// The value after `--api-key` in a command line sits in a list, where no key names it.
function withoutFlagValues(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const flag = value[index - 1]
      return typeof flag === 'string' && SECRET_FLAG.test(flag) && typeof item !== 'object'
        ? REDACTED
        : withoutFlagValues(item)
    })
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, withoutFlagValues(child)]),
    )
  }
  return value
}

export function redactHermesConfig(text: string, home: string): string | null {
  let config: unknown
  try {
    config = parse(text)
  } catch {
    return null
  }
  const scrubHome = homeScrubber(home)
  const scrubbed = mapStrings(
    config,
    (value) => withoutInlineSecrets(scrubHome(value)),
    (key, child) => (isSecretEntry(key, child) ? REDACTED : undefined),
  )
  return stringify(withoutFlagValues(scrubbed))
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
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return {
      kind: 'omitted',
      note:
        code === 'ENOENT'
          ? `${HERMES_CONFIG_ENTRY} was omitted: Hermes has none yet.`
          : `${HERMES_CONFIG_ENTRY} was omitted: it could not be read (${code ?? 'unknown error'}).`,
    }
  }
  let redacted: string | null
  try {
    redacted = redactHermesConfig(text, userHome)
  } catch (error) {
    if (!(error instanceof Error && error.message === CYCLIC_VALUE)) throw error
    return {
      kind: 'omitted',
      note: `${HERMES_CONFIG_ENTRY} was omitted: it refers to itself (a recursive YAML alias).`,
    }
  }
  if (redacted === null) {
    return { kind: 'omitted', note: `${HERMES_CONFIG_ENTRY} was omitted: it could not be parsed.` }
  }
  return { kind: 'included', text: redacted }
}
