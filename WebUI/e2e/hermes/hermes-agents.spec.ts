import { test, expect } from '../fixtures'
import { forEachHermesBackend } from '../hermesDriver'

// A saved Agent whose Settings Template picks the Hermes harness, run both ways an Agent runs:
// a Trial Run in the Agent Library, and an Agent Run in a Session from the prompt bar. Its Step
// calls todo_list, which only Hermes has, so the tool card proves which harness ran it; a small
// model sometimes hands it to a subagent instead, and delegate_task is Hermes-only too.

const STEP =
  'Call the todo_list tool yourself, without delegating, to create a todo list with one ' +
  'item: check the e2e agent. Then reply with the word done.'

const HERMES_PROOF = { 'a Hermes-only tool': ['todo_list', 'delegate_task'] }

test.describe('Hermes saved Agents', { tag: '@hermes' }, () => {
  forEachHermesBackend((backend) => {
    // One Agent per backend, reused by later runs instead of piling up in the Library.
    const agent = `Hermes e2e agent (${backend.name})`

    test('a saved Agent runs on Hermes in a Trial Run and in a Session', async ({ app }) => {
      test.setTimeout(60 * 60_000)

      await app.installAllBackends()
      await app.hermes.ensureInstalled()

      const ready = await app.hermes.prepareLibraryAgent({ name: agent, step: STEP, backend })
      test.skip(!ready, `${backend.name} is not offered in this product mode`)

      await test.step('A Trial Run runs the Step on Hermes', async () => {
        await app.library.startTrialRun()
        await app.hermes.waitForTrialRun()
        await app.hermes.expectToolsCompleted(HERMES_PROOF, app.library.trialLog)
        await expect(
          app.library.trialLog.getByRole('region', { name: 'Assistant reply' }).last(),
        ).toContainText(/\S/)
      })

      await test.step('The Settings Template keeps the Hermes harness', async () => {
        await app.library.showTab('Attributes')
        await expect(app.library.harness.option('Hermes Agent')).toHaveAttribute(
          'aria-checked',
          'true',
        )
        await app.library.close()
      })

      await test.step('An Agent Run in a Session runs on Hermes too', async () => {
        expect(await app.main.pickAgent(agent), `"${agent}" should be in the picker`).toBe(true)
        await app.main.runAgentButton.click()
        await app.waitForAgenticMediaTurn(15 * 60_000)
        await app.agent.assertNoTurnError()
        await app.hermes.expectToolsCompleted(HERMES_PROOF)
      })
    })
  })
})
