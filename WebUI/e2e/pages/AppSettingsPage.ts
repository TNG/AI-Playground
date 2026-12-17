import { type Locator, type Page, expect } from '@playwright/test'
import { AppShellPage } from './AppShellPage'

/**
 * Page object for the "App Settings" tab of the App Settings dialog — its Speech
 * section, which owns the machine-level speech settings (ADR-0004): the TTS
 * engine, voice and language pickers, the created-voice editor and the
 * saved-voice list.
 *
 * Everything is located by role + accessible name inside the section's cards
 * ("Text to Speech", "Custom voices" — rendered only while the Qwen TTS engine
 * is selected — and "Speech to Text"), so the ARIA the app carries is what
 * this drives. The Speech section is reachable with no speech backend running;
 * only synthesis does.
 */
export class AppSettingsPage {
  private readonly shell: AppShellPage

  constructor(private readonly page: Page) {
    this.shell = new AppShellPage(page)
  }

  /** The Speech section of the App Settings tab. */
  private get speech(): Locator {
    return this.shell
      .settingsPanel('App Settings')
      .getByRole('region', { name: 'Speech', exact: true })
  }

  /** The "Text to Speech" card: the endpoint toggle, engine and voice pickers. */
  private get ttsCard(): Locator {
    return this.speech.getByRole('region', { name: 'Text to Speech', exact: true })
  }

  /** The "Custom voices" card: the create/edit-voice form and the saved-voice list. */
  private get voicesCard(): Locator {
    return this.speech.getByRole('region', { name: 'Custom voices', exact: true })
  }

  /** Open the App Settings dialog on its App Settings tab. No-op if already open. */
  async open(): Promise<void> {
    await this.shell.openAppSettings()
  }

  /** Close the App Settings dialog. */
  async close(): Promise<void> {
    await this.shell.ensureSettingsClosed()
  }

  /**
   * Create a custom ("designed") TTS voice in the "Custom voices" card
   * (SettingsTtsVoiceEditor.vue "Create a custom voice" form): fill the name +
   * description, then "Save & preview" — which synthesizes the voice's own
   * introduction, plays it, and only then saves the voice with that WAV as its
   * preview. Confirms it lands in the "Your voices" list. Saving makes the new
   * voice the active one (see `saveCurrentVoice` → `applySavedVoice`), so the
   * next synthesis uses it. Requires App Settings open with the Qwen TTS
   * engine selected (the card renders only for it).
   *
   * `expectOverwrite`: the name already exists, so saving raises the replace
   * confirmation, which this then accepts.
   *
   * `resolveDownloads`: run after the save is submitted and before waiting for it to
   * land. Voice design pulls its own weights at save time, so on a machine that
   * hasn't got them the click raises the model-download dialog and the save cannot
   * finish until it is confirmed — waiting for the form to clear first would just
   * deadlock against a dialog nobody is going to answer. The caller owns the
   * download policy (which models are acceptable, gated handling), so it passes
   * the resolver in rather than this page object reaching for one.
   */
  async createTtsVoice(opts: {
    name: string
    description: string
    expectOverwrite?: boolean
    resolveDownloads?: () => Promise<unknown>
  }): Promise<void> {
    const card = this.voicesCard
    // The form fields are the only inputs carrying these placeholders (name = "e.g.
    // Tammy", description = the "…British man…" example), so they're stable handles
    // that don't depend on label wiring.
    await card.getByPlaceholder('e.g. Tammy').fill(opts.name)
    await card.getByPlaceholder(/British man/).fill(opts.description)

    const save = card.getByRole('button', { name: 'Save & preview' })
    await expect(
      save,
      'Save & preview is disabled until name + description are filled',
    ).toBeEnabled()
    await save.click()

    if (opts.expectOverwrite) {
      const dialog = this.page.getByRole('dialog', { name: 'Warning' })
      await expect(dialog, 'saving over an existing voice must ask first').toBeVisible({
        timeout: 15_000,
      })
      await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
    }

    // Before the wait below, never after — the save blocks on these downloads.
    await opts.resolveDownloads?.()

    // Wait for the *save* to land, not merely for a row to exist: overwriting an
    // existing voice leaves its row on screen throughout, so a visibility check there
    // passes instantly and lets the caller race ahead while the preview is still being
    // synthesized -- which then clones the previous recording. The form is cleared only
    // by a successful save (`resetVoiceForm`), so an empty name field is the
    // unambiguous signal, and an idle button confirms the synthesis finished.
    await expect(
      card.getByPlaceholder('e.g. Tammy'),
      'the create-voice form is cleared once the save completes',
    ).toHaveValue('', { timeout: 10 * 60_000 })
    // Not `toBeEnabled` on the button: clearing the form is what disables it (the save
    // needs a name and a description). Its *label* is the busy indicator, and the
    // locator above already matches on the idle one.

    // Saved voices render in the "Your voices" list; our new one proves the save landed.
    // Match the name exactly: the card's rows are the only place it appears as bare
    // text (the active-voice dropdown that also shows it lives in the "Text to
    // Speech" card, outside this scope).
    await expect(
      card.getByText(opts.name, { exact: true }),
      'the newly created voice should appear in the "Your voices" list',
    ).toBeVisible({ timeout: 30_000 })
  }

  /** The seed field on the create/edit-voice form (the shared RandomNumber row). */
  private ttsSeedGroup(): Locator {
    return this.voicesCard.getByRole('group', { name: 'Seed', exact: true })
  }

  private ttsSeedInput(): Locator {
    return this.ttsSeedGroup().getByRole('textbox', { name: 'Seed', exact: true })
  }

  /** Read the seed currently on the create/edit-voice form. */
  async ttsSeed(): Promise<string> {
    return (await this.ttsSeedInput().inputValue()).trim()
  }

  /** Set the seed on the create/edit-voice form, pinning which speaker is drawn. */
  async setTtsSeed(seed: number): Promise<void> {
    await this.ttsSeedInput().fill(String(seed))
    await expect(this.ttsSeedInput()).toHaveValue(String(seed))
  }

  /** Roll a different speaker for the same description (the seed row's dice). */
  async rollTtsSeed(): Promise<string> {
    const before = await this.ttsSeed()
    await this.ttsSeedGroup().getByRole('button', { name: 'Regenerate' }).click()
    await expect.poll(() => this.ttsSeed(), { timeout: 10_000 }).not.toEqual(before)
    return this.ttsSeed()
  }

  /** A saved voice's row in the "Your voices" list. */
  private savedVoiceRow(name: string): Locator {
    return this.voicesCard.getByRole('listitem', { name, exact: true })
  }

  /** Play a saved voice's stored preview (no synthesis). */
  async playSavedTtsVoice(name: string): Promise<void> {
    await this.savedVoiceRow(name)
      .getByRole('button', { name: `Play ${name}` })
      .click()
  }

  /** Whether a saved voice offers playback — i.e. it has a stored preview WAV. */
  async savedTtsVoiceHasPreview(name: string): Promise<boolean> {
    return this.savedVoiceRow(name)
      .getByRole('button', { name: `Play ${name}` })
      .isEnabled()
  }

  /** Load a saved voice back into the create/edit form. */
  async editSavedTtsVoice(name: string): Promise<void> {
    await this.savedVoiceRow(name)
      .getByRole('button', { name: `Edit ${name}` })
      .click()
    await expect(this.voicesCard.getByPlaceholder('e.g. Tammy')).toHaveValue(name)
  }

  /**
   * The "Voice" picker in the "Text to Speech" card (SettingsTtsVoicePickers.vue): its row
   * is a group named exactly "Voice", so it can't drift onto the "Your voices" list.
   */
  private ttsVoiceTrigger(): Locator {
    return this.ttsCard.getByRole('group', { name: 'Voice', exact: true }).getByRole('button')
  }

  /**
   * Select an entry from the "Voice" picker — a built-in speaker (listed as
   * "Ryan — English") or a saved one ("Tammy (your voice)"). Pass a regex to match a
   * prefix. Requires App Settings open with a Qwen or Kokoro TTS engine selected
   * (the external endpoint sets its voice elsewhere).
   */
  async selectTtsVoice(label: string | RegExp): Promise<void> {
    await this.selectFromPicker(this.ttsVoiceTrigger(), label)
  }

  /**
   * The Text-to-Speech engine ("Model") picker trigger in SettingsTtsInferencing. It's the only
   * dropdown whose label shows the current engine, so we locate it by that text
   * ("Qwen TTS" or "Kokoro …") rather than by the ambiguous "Model" row label (the
   * fallback-endpoint form also has a "Model" field).
   */
  private ttsEngineTrigger(): Locator {
    return this.ttsCard.getByRole('button').filter({ hasText: /Qwen TTS|Kokoro/ })
  }

  /**
   * Select the Text-to-Speech engine ("Qwen TTS" or "Kokoro (OpenVINO)") from the
   * "Text to Speech" card. Requires App Settings open. The trigger's label
   * reflects the choice once it lands.
   */
  async selectTtsEngine(label: string): Promise<void> {
    await this.selectFromPicker(this.ttsEngineTrigger(), label)
  }

  /** Open a dropdown trigger, pick the entry matching `label`, and wait for the
   *  trigger's own label to reflect the choice. */
  private async selectFromPicker(trigger: Locator, label: string | RegExp): Promise<void> {
    await trigger.click()
    const menu = this.page.getByRole('menu')
    await menu.getByRole('menuitem', { name: label }).first().click()
    await menu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {})
    await expect(trigger).toContainText(label, { timeout: 15_000 })
  }

  /**
   * Remove a saved TTS voice if it is listed, so a run that shares persisted app state
   * with an earlier one still *creates* the voice rather than re-saving it. No-op when
   * the voice isn't there.
   */
  async deleteTtsVoiceIfPresent(name: string): Promise<void> {
    const row = this.savedVoiceRow(name)
    if ((await row.count()) === 0) return
    await row
      .first()
      .getByRole('button', { name: `Delete ${name}` })
      .click()
    await expect(row, `saved voice "${name}" should be gone after Delete`).toHaveCount(0)
  }
}
