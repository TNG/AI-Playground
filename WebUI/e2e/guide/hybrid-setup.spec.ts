import fs from 'fs'
import path from 'path'
import { test, expect } from '@playwright/test'
import { AppDriver } from '../appDriver'
import { closeApp, E2E_USER_DATA_DIR, launchElectronApp, prepareWindow } from '../fixtures'
import { getMainWindow } from '../helpers'
import { modelName } from '@/lib/modelNames'

// Not a test: `npm run e2e:hybrid:setup` opens Hybrid Cloud Setup on the e2e userData for a person
// to paste the provider's API key into. The plain fixtures would trace the app, so this launches it
// untraced, and nothing here reads the key: it stays encrypted by safeStorage in the userData.

/** Where runGuideLoop.mjs restores the provider from when the e2e userData was deleted. */
const BACKUP_DIR = `${E2E_USER_DATA_DIR}-hybrid-backup`
const SETUP_TIMEOUT = 30 * 60_000

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

test('set up the Hybrid Cloud provider the guide runs on', async () => {
  test.skip(!process.env.E2E_HYBRID_SETUP, 'only through npm run e2e:hybrid:setup')
  test.setTimeout(SETUP_TIMEOUT + 30 * 60_000)

  const electronApp = await launchElectronApp()
  const page = await getMainWindow(electronApp)
  await prepareWindow(page)
  const app = new AppDriver(page)
  let state: {
    section: unknown
    selectedProviderId?: string
    providers: { id: string; name: string; hasKey: boolean; models: string[]; error?: string }[]
  }
  try {
    await app.installAllBackends()
    await app.components.open()
    await app.components.setEnabled('Hybrid Cloud', true)
    await app.components.openCloudFromRow()

    console.log(
      '\n[hybrid-setup] In the app: add the provider (base URL + API key), check its model list, ' +
        'then click Done.\n',
    )
    await expect(app.components.cloudView).toBeHidden({ timeout: SETUP_TIMEOUT })

    // The live list, as the app fetches it on a backend switch: the stored one can be stale.
    state = await page.evaluate(async () => {
      const read = await window.electronAPI.preferences.read()
      const section = (read.success ? read.sections.cloudMode : undefined) as
        | {
            selectedProviderId?: string
            providers?: { id: string; name: string; baseUrl: string; authStyle?: string }[]
          }
        | undefined
      const providers = await Promise.all(
        (section?.providers ?? []).map(async (p) => {
          const hasKey = !!(await window.electronAPI.cloudProvider.getKey(p.id))
          const base = { id: p.id, name: p.name, hasKey }
          if (!hasKey || !p.baseUrl.trim()) return { ...base, models: [] }
          const listed = await window.electronAPI.cloudProvider.listModels(
            p.id,
            p.baseUrl,
            p.authStyle ?? 'bearer',
          )
          return listed.success
            ? { ...base, models: listed.data.map((m) => String(m.id)) }
            : { ...base, models: [], error: listed.error }
        }),
      )
      return { section, selectedProviderId: section?.selectedProviderId, providers }
    })
  } finally {
    await closeApp(electronApp)
  }

  for (const p of state.providers) {
    const models = p.error ? `model list failed: ${p.error}` : `models ${p.models.join(', ')}`
    console.log(`[hybrid-setup] ${p.name}: key ${p.hasKey ? 'stored' : 'MISSING'}, ${models}`)
  }
  // The guide picks E2E_HYBRID_PROVIDER by name, else runs on the selected provider.
  const wanted = process.env.E2E_HYBRID_PROVIDER?.trim()
  const target = wanted
    ? state.providers.find((p) => p.name === wanted)
    : state.providers.find((p) => p.id === state.selectedProviderId)
  const targetName = wanted ? `E2E_HYBRID_PROVIDER "${wanted}"` : 'the selected provider'
  expect(target, `${targetName} is set up`).toBeDefined()
  expect(target?.hasKey, `${targetName} has a stored key`).toBe(true)

  // safeStorage's key lives in Local State, so the key files are useless without it.
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true })
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  const keyFiles = fs
    .readdirSync(E2E_USER_DATA_DIR)
    .filter((f) => /^cloud-provider-.+\.json$/.test(f))
  for (const file of ['Local State', ...keyFiles]) {
    fs.copyFileSync(path.join(E2E_USER_DATA_DIR, file), path.join(BACKUP_DIR, file))
  }
  fs.writeFileSync(path.join(BACKUP_DIR, 'cloudMode.json'), JSON.stringify(state.section, null, 2))
  console.log(`[hybrid-setup] Backed up to ${BACKUP_DIR}`)

  const model = process.env.E2E_HYBRID_MODEL?.trim()
  if (model) {
    expect(target?.models, `${targetName} serves E2E_HYBRID_MODEL`).toContain(model)
    // The picker shows an id by its short name, and ids sharing one collapse into one row.
    const { label } = modelName(model)
    const sameName = target?.models.filter((m) => m !== model && modelName(m).label === label)
    expect(sameName, `no other model the picker would also show as "${label}"`).toEqual([])
  }
})
