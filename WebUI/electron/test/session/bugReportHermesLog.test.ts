import { describe, expect, it } from 'vitest'
import {
  cutHermesLocalLog,
  cutHermesUtcLog,
  hermesTurnWindows,
  parseHermesLog,
  selectHermesAgentRecords,
} from '../../session/bugReportHermesLog'
import { mergeTurnWindows } from '../../session/bugReportTurnWindows'

const TURN_START =
  "2026-12-11 10:17:14,122 INFO [aipg-agent-dc277a22] agent.turn_context: conversation turn: session=aipg-agent-dc277a22 model=llamaCPP/Qwen3.5-9B-Q4_K_M.gguf provider=custom platform=api_server history=2 msg='fetch the page'"
const WEB_EXTRACT =
  '2026-12-11 10:18:01,203 INFO tools.web_tools: Web extract via firecrawl: 1 URL(s)'

describe('parseHermesLog', () => {
  it('reads tagged and untagged lines into records', () => {
    expect(parseHermesLog(`${TURN_START}\n${WEB_EXTRACT}\n`)).toEqual([
      {
        localTime: '2026-12-11 10:17:14,122',
        level: 'INFO',
        sessionTag: 'aipg-agent-dc277a22',
        logger: 'agent.turn_context',
        text: "conversation turn: session=aipg-agent-dc277a22 model=llamaCPP/Qwen3.5-9B-Q4_K_M.gguf provider=custom platform=api_server history=2 msg='fetch the page'",
        raw: TURN_START,
      },
      {
        localTime: '2026-12-11 10:18:01,203',
        level: 'INFO',
        logger: 'tools.web_tools',
        text: 'Web extract via firecrawl: 1 URL(s)',
        raw: WEB_EXTRACT,
      },
    ])
  })

  it('does not take a bracket inside the message for a session tag', () => {
    const line =
      '2026-12-09 10:10:39,269 INFO gateway.platforms.api_server: [Api_Server] API server listening on http://127.0.0.1:55000 (model: hermes-agent)'
    const [record] = parseHermesLog(line)
    expect(record.sessionTag).toBeUndefined()
    expect(record.logger).toBe('gateway.platforms.api_server')
  })

  it('folds untimestamped continuation lines into the record before them', () => {
    const text = [
      '2026-12-11 10:18:02,250 ERROR [aipg-agent-dc277a22] agent.tool_executor: Tool web_extract raised',
      'Traceback (most recent call last):',
      '  File "web_tools.py", line 12, in extract',
      'ssl.SSLError: certificate verify failed',
      WEB_EXTRACT,
    ].join('\n')
    const records = parseHermesLog(text)
    expect(records).toHaveLength(2)
    expect(records[0].text).toBe(
      'Tool web_extract raised\nTraceback (most recent call last):\n  File "web_tools.py", line 12, in extract\nssl.SSLError: certificate verify failed',
    )
    expect(records[0].raw.split('\n')).toHaveLength(4)
    expect(records[1].logger).toBe('tools.web_tools')
  })

  it('drops continuation lines that have no record before them', () => {
    expect(parseHermesLog(`  orphan tail\n${WEB_EXTRACT}`)).toHaveLength(1)
  })
})

const SESSION = 'aipg-agent-dc277a22'
const OTHER = 'aipg-agent-6da6b414'
const BERLIN_WINTER = { utcOffsetMinutes: 60 }

const SESSION_LOG = [
  "2026-12-11 10:10:00,000 INFO tools.web_tools: Web search via keenable: 'before' (limit: 5)",
  `2026-12-11 10:14:43,170 INFO [${OTHER}] agent.turn_context: conversation turn: session=${OTHER} model=Qwen3.5-9B history=0 msg='summarise the page'`,
  `2026-12-11 10:15:34,906 INFO [${OTHER}] agent.tool_executor: tool mcp__aipg__web_fetch completed (0.79s, 11662 chars)`,
  `2026-12-11 10:15:57,466 INFO [${OTHER}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=2`,
  `2026-12-11 10:15:57,480 INFO gateway.run: response ready: platform=api_server chat=${OTHER} session=agent:main:api_server:dm:${OTHER} time=74.3s api_calls=2 response=1203 chars`,
  '2026-12-11 10:16:20,645 WARNING hermes.security_audit:   [security 1/1] SSH password authentication is ENABLED (default — no explicit directive).',
  "2026-12-11 10:16:20,700 INFO hermes_cli.plugins: Plugin 'web-firecrawl' registered web provider: firecrawl",
  `2026-12-11 10:16:21,665 INFO [${SESSION}] agent.turn_context: conversation turn: session=${SESSION} model=Qwen3.5-9B history=0 msg='fetch the page'`,
  `2026-12-11 10:16:22,301 INFO [${OTHER}] agent.conversation_loop: API call #3: model=Qwen3.5-9B in=100 out=10`,
  '2026-12-11 10:17:14,091 INFO tools.registry: check_fn _browser_cdp_check returned False; dependent tools will be unavailable this turn',
  '2026-12-11 10:17:14,095 INFO tools.registry: Registered tool web_extract',
  '2026-12-11 10:18:01,203 INFO tools.web_tools: Web extract via firecrawl: 1 URL(s)',
  '2026-12-11 10:18:01,204 INFO plugins.web.firecrawl.provider: Firecrawl keyless extract: 1 URL(s)',
  `2026-12-11 10:18:02,247 WARNING [${SESSION}] agent.tool_executor: Tool web_extract returned error (1.10s): {   "results": [     {       "url": "https://example.org",       "error": "Keyless Firecrawl extract failed: HTTP 500: SCRAPE_SSL_ERROR"`,
  `2026-12-11 10:18:22,759 INFO [${SESSION}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=3`,
  "2026-12-11 10:18:22,800 WARNING tools.mcp_tool: MCP server 'aipg': tools changed dynamically — removed: mcp__aipg__web_fetch, mcp__aipg__web_search.",
  `2026-12-11 10:18:22,812 INFO gateway.run: response ready: platform=api_server chat=${SESSION} session=agent:main:api_server:dm:${SESSION} time=68.7s api_calls=3 response=805 chars`,
  "2026-12-11 10:30:00,000 INFO tools.web_tools: Web search via keenable: 'after' (limit: 5)",
  `2026-12-11 10:31:00,000 INFO gateway.run: response ready: platform=api_server chat=${SESSION} session=agent:main:api_server:dm:${SESSION} time=2.0s api_calls=1 response=5 chars`,
].join('\n')

describe('selectHermesAgentRecords', () => {
  function select(ids: string[]): string[] {
    const records = parseHermesLog(SESSION_LOG)
    const idSet = new Set(ids)
    const windows = mergeTurnWindows(hermesTurnWindows(records, idSet, BERLIN_WINTER))
    return selectHermesAgentRecords(records, {
      ids: idSet,
      windows,
      clock: BERLIN_WINTER,
    }).map((record) => record.localTime.slice(11))
  }

  it("keeps the Session's tagged lines and the untagged lines inside its turns, minus noise", () => {
    expect(select([SESSION])).toEqual([
      '10:16:21,665',
      '10:17:14,095',
      '10:18:01,203',
      '10:18:01,204',
      '10:18:02,247',
      '10:18:22,759',
      '10:18:22,800',
      '10:18:22,812',
      '10:31:00,000',
    ])
  })

  it("drops another session's tagged lines and response-ready lines even inside a window", () => {
    const kept = select([SESSION])
    expect(kept).not.toContain('10:16:22,301')
    expect(kept).not.toContain('10:15:57,480')
  })

  it('takes a response-ready line naming the id as tagged with it', () => {
    expect(select([OTHER])).toContain('10:15:57,480')
  })
})

describe('cutting gui.log and tui_gateway_crash.log to the turn windows', () => {
  const windows = mergeTurnWindows([
    {
      startMs: Date.parse('2026-12-11T09:16:21.665Z'),
      endMs: Date.parse('2026-12-11T09:18:22.759Z'),
    },
  ])

  it('keeps the gui.log lines inside a window, read in local time', () => {
    const gui = [
      '2026-12-09 10:12:32,973 INFO tui_gateway.ws: ws accepted peer=127.0.0.1:64667',
      '2026-12-11 10:16:31,564 INFO tui_gateway.ws: ws accepted peer=127.0.0.1:53330',
      '2026-12-11 10:18:34,593 INFO tui_gateway.ws: ws closed peer=127.0.0.1:53330 reason=client_disconnect(code=1001,reason=) messages=11',
    ].join('\n')
    expect(cutHermesLocalLog(gui, windows, BERLIN_WINTER)).toBe(
      '2026-12-11 10:16:31,564 INFO tui_gateway.ws: ws accepted peer=127.0.0.1:53330\n',
    )
  })

  it('keeps the crash log lines inside a window, read as UTC', () => {
    const crash = [
      '[tui-parent] 2026-12-09T09:12:46.422Z graceful-exit received signal=SIGHUP → killing gateway',
      '[tui-parent] 2026-12-11T09:16:19.609Z [lifecycle] transport exit code=1012 reason=gateway websocket closed (1012)',
      '  at reconnect (gateway.js:12)',
      '[tui-parent] 2026-12-11T09:16:31.680Z graceful-exit received signal=SIGHUP → killing gateway',
    ].join('\n')
    expect(cutHermesUtcLog(crash, windows)).toBe(
      [
        '[tui-parent] 2026-12-11T09:16:19.609Z [lifecycle] transport exit code=1012 reason=gateway websocket closed (1012)',
        '  at reconnect (gateway.js:12)',
        '[tui-parent] 2026-12-11T09:16:31.680Z graceful-exit received signal=SIGHUP → killing gateway',
        '',
      ].join('\n'),
    )
  })

  it("selects a summer turn's crash lines when the report is made in winter", () => {
    const summer = [
      "2026-07-01 12:00:00,000 INFO [aipg-agent-dc277a22] agent.turn_context: conversation turn: session=aipg-agent-dc277a22 msg='hi'",
      '2026-07-01 12:01:00,000 INFO [aipg-agent-dc277a22] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop)',
    ].join('\n')
    const summerWindows = mergeTurnWindows(
      hermesTurnWindows(parseHermesLog(summer), new Set(['aipg-agent-dc277a22']), {
        timeZone: 'Europe/Berlin',
        utcOffsetMinutes: 60,
      }),
    )
    const crash = '[tui-parent] 2026-07-01T10:00:30.000Z [lifecycle] transport exit code=1012'
    expect(cutHermesUtcLog(crash, summerWindows)).toBe(`${crash}\n`)
  })

  it('cuts to nothing when no line falls in a window', () => {
    expect(cutHermesUtcLog('[tui-parent] 2026-12-01T00:00:00.000Z start', windows)).toBe('')
  })
})
