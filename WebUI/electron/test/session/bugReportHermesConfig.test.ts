import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  hermesEnvironmentNames,
  readHermesConfigEntry,
  redactHermesConfig,
} from '../../session/bugReportHermesConfig'

const HOME = '/home/reporter'

function redacted(config: unknown): Record<string, unknown> {
  const text = redactHermesConfig(JSON.stringify(config, null, 2), HOME)
  if (text === null) throw new Error('expected a config')
  return parse(text) as Record<string, unknown>
}

describe('redactHermesConfig', () => {
  it('redacts the model api key and keeps the rest', () => {
    expect(
      redacted({
        model: { default: 'aipg-local', api_key: 'sk-model-secret', context_length: 65536 },
      }),
    ).toEqual({ model: { default: 'aipg-local', api_key: '<redacted>', context_length: 65536 } })
  })

  it('redacts provider keys, the MCP Authorization header and a nested custom key', () => {
    expect(
      redacted({
        providers: {
          'ai-playground': { base_url: 'http://127.0.0.1:41000/v1', api_key: 'sk-proxy' },
          other: { apiKey: 'sk-other' },
        },
        mcp_servers: {
          aipg: {
            url: 'http://127.0.0.1:41001/mcp',
            headers: { Authorization: 'Bearer mcp-secret' },
          },
        },
        plugins: { custom: { deep: { client_secret: 'abc', refresh_token: { value: 'xyz' } } } },
      }),
    ).toEqual({
      providers: {
        'ai-playground': { base_url: 'http://127.0.0.1:41000/v1', api_key: '<redacted>' },
        other: { apiKey: '<redacted>' },
      },
      mcp_servers: {
        aipg: { url: 'http://127.0.0.1:41001/mcp', headers: { Authorization: '<redacted>' } },
      },
      plugins: { custom: { deep: { client_secret: '<redacted>', refresh_token: '<redacted>' } } },
    })
  })

  it('replaces the home folder in paths', () => {
    expect(
      redacted({
        terminal: { cwd: '/home/reporter/Documents/AI-Playground/games/asteroids' },
        skills: { dirs: ['/home/reporter/skills', '/opt/shared'] },
        '/home/reporter/odd-name': 'x',
      }),
    ).toEqual({
      terminal: { cwd: '~/Documents/AI-Playground/games/asteroids' },
      skills: { dirs: ['~/skills', '/opt/shared'] },
      '~/odd-name': 'x',
    })
  })

  it('replaces a Windows home folder whatever its slashes or case', () => {
    const text = redactHermesConfig(
      JSON.stringify({ a: 'C:\\Users\\Reporter\\work', b: 'c:/users/reporter/work' }),
      'C:\\Users\\Reporter',
    )
    expect(parse(text ?? '')).toEqual({ a: '~\\work', b: '~/work' })
  })

  it('returns null for a config that is not YAML', () => {
    expect(redactHermesConfig('model: [unclosed', HOME)).toBeNull()
  })

  it('keeps numeric token counts and limits', () => {
    expect(
      redacted({
        compression: { max_tokens: 4096, keep_recent_tokens: 2000, enabled: true },
        budget: { token_limit: 8000 },
      }),
    ).toEqual({
      compression: { max_tokens: 4096, keep_recent_tokens: 2000, enabled: true },
      budget: { token_limit: 8000 },
    })
  })

  it('redacts a numeric value under a secret key, keeping booleans and empty values', () => {
    expect(
      redacted({
        auth: { password: 123456, api_key: 987654321, token: 42, secret_enabled: true },
        api_token: null,
      }),
    ).toEqual({
      auth: {
        password: '<redacted>',
        api_key: '<redacted>',
        token: '<redacted>',
        secret_enabled: true,
      },
      api_token: null,
    })
  })
})

describe('redactHermesConfig beyond secret-named keys', () => {
  it('redacts the value after a secret flag in a list, and in flag=value form', () => {
    expect(
      redacted({
        mcp_servers: {
          github: { args: ['run', '--api-key', 'ghp_abc123', '--token=t0k3n', '--verbose', 'x'] },
        },
      }),
    ).toEqual({
      mcp_servers: {
        github: {
          args: ['run', '--api-key', '<redacted>', '--token=<redacted>', '--verbose', 'x'],
        },
      },
    })
  })

  it('redacts credentials inside URLs and query strings', () => {
    expect(
      redacted({
        proxy: 'https://user:pass@proxy.example/v1',
        search: 'https://api.example/search?q=x&api_key=abc123&lang=en',
      }),
    ).toEqual({
      proxy: 'https://<redacted>@proxy.example/v1',
      search: 'https://api.example/search?q=x&api_key=<redacted>&lang=en',
    })
  })

  it('redacts well-known token shapes and bearer credentials anywhere in a string', () => {
    expect(
      redacted({
        note: 'use sk-ABCDEFGHIJKLMNOPQRSTUV and hf_abcdefghijklmnopqrstuv',
        header: 'Bearer abcdefgh12345678',
      }),
    ).toEqual({ note: 'use <redacted> and <redacted>', header: 'Bearer <redacted>' })
  })

  it('leaves ordinary values alone', () => {
    const config = {
      model: {
        default: 'llamaCPP/unsloth/Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf',
        base_url: 'http://127.0.0.1:54610/v1',
      },
      args: ['--verbose', 'run', '--port', '8080'],
      task: 'risk-assessment',
    }
    expect(redacted(config)).toEqual(config)
  })
})

describe('hermesEnvironmentNames', () => {
  const env = {
    TAVILY_API_KEY: 'tvly-secret',
    BRAVE_SEARCH_API_KEY: 'brave-secret',
    FIRECRAWL_API_URL: 'http://firecrawl.internal',
    KEENABLE_API_KEY: '',
    https_proxy: 'http://user:pass@proxy.internal:3128',
    NO_PROXY: 'localhost',
    OPENAI_API_KEY: 'sk-unrelated',
    PATH: '/usr/bin',
  }

  it('names the set web provider and proxy variables, sorted', () => {
    expect(hermesEnvironmentNames(env)).toEqual({
      webProviderEnv: ['BRAVE_SEARCH_API_KEY', 'FIRECRAWL_API_URL', 'TAVILY_API_KEY'],
      proxyEnv: ['NO_PROXY', 'https_proxy'],
    })
  })

  it('never returns a value', () => {
    const text = JSON.stringify(hermesEnvironmentNames(env))
    for (const value of Object.values(env).filter(Boolean)) expect(text).not.toContain(value)
  })
})

describe('readHermesConfigEntry', () => {
  it('says Hermes has no config only when the file is missing', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-hermes-config-'))
    try {
      expect(await readHermesConfigEntry(home, HOME)).toEqual({
        kind: 'omitted',
        note: 'hermes/config.yaml was omitted: Hermes has none yet.',
      })
      await fs.mkdir(path.join(home, 'config.yaml'))
      expect(await readHermesConfigEntry(home, HOME)).toEqual({
        kind: 'omitted',
        note: expect.stringMatching(
          /^hermes\/config\.yaml was omitted: it could not be read \(E[A-Z]+\)\.$/,
        ),
      })
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  it('omits a config whose YAML refers to itself and says why', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-hermes-config-'))
    try {
      await fs.writeFile(path.join(home, 'config.yaml'), 'a: &loop\n  b: *loop\n')
      expect(await readHermesConfigEntry(home, HOME)).toEqual({
        kind: 'omitted',
        note: 'hermes/config.yaml was omitted: it refers to itself (a recursive YAML alias).',
      })
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  it('keeps a config that reuses an alias without looping', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-hermes-config-'))
    try {
      await fs.writeFile(
        path.join(home, 'config.yaml'),
        'base: &base\n  url: http://127.0.0.1:1\none: *base\ntwo: *base\n',
      )
      const entry = await readHermesConfigEntry(home, HOME)
      expect(entry.kind).toBe('included')
      if (entry.kind === 'included') {
        expect(parse(entry.text)).toEqual({
          base: { url: 'http://127.0.0.1:1' },
          one: { url: 'http://127.0.0.1:1' },
          two: { url: 'http://127.0.0.1:1' },
        })
      }
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })
})
