/** The App tab's rail groups; the jump list the dialog expands under its tab. */
export type AppSettingsGroupId =
  'general' | 'huggingFace' | 'tools' | 'permissions' | 'remoteKernel' | 'advanced'

export type AppSettingsSectionId =
  | 'language'
  | 'theme'
  | 'promptBarStyle'
  | 'huggingFace'
  | 'speech'
  | 'mediaModes'
  | 'mcp'
  | 'permissions'
  | 'hide'
  | 'remoteKernel'
  | 'advanced'

export type AppSettingsPartId =
  | 'language'
  | 'theme'
  | 'promptBarStyle'
  | 'huggingFace'
  | 'speech'
  | 'mediaModes'
  | 'mcp'
  | 'permissions'
  | 'hideMessages'
  | 'remoteKernel'
  | 'developer'
  | 'demoMode'

type DemoPolicy = 'block' | 'hide' | 'allow'

type PartSpec = { id: AppSettingsPartId; demo: DemoPolicy; needsPasscode?: true }
type SectionSpec = {
  id: AppSettingsSectionId
  group: AppSettingsGroupId
  heading: boolean
  parts: PartSpec[]
}

export type AppSettingsPart = { id: AppSettingsPartId; blocked: boolean; disabled: boolean }
export type AppSettingsSectionLayout = {
  id: AppSettingsSectionId
  group: AppSettingsGroupId
  /** The section's own heading; single-part sections head themselves. */
  heading: boolean
  parts: AppSettingsPart[]
}
export type AppSettingsGroupLayout = {
  id: AppSettingsGroupId
  sections: AppSettingsSectionLayout[]
}

const SECTIONS: SectionSpec[] = [
  { id: 'language', group: 'general', heading: false, parts: [{ id: 'language', demo: 'block' }] },
  { id: 'theme', group: 'general', heading: false, parts: [{ id: 'theme', demo: 'hide' }] },
  {
    id: 'promptBarStyle',
    group: 'general',
    heading: false,
    parts: [{ id: 'promptBarStyle', demo: 'allow' }],
  },
  {
    id: 'mediaModes',
    group: 'general',
    heading: false,
    parts: [{ id: 'mediaModes', demo: 'block' }],
  },
  // The Hide group stays open in demo mode: with the feature enabled there,
  // both hiding and bringing messages back must work.
  { id: 'hide', group: 'general', heading: true, parts: [{ id: 'hideMessages', demo: 'allow' }] },
  {
    id: 'huggingFace',
    group: 'huggingFace',
    heading: false,
    parts: [{ id: 'huggingFace', demo: 'block' }],
  },
  { id: 'speech', group: 'tools', heading: false, parts: [{ id: 'speech', demo: 'block' }] },
  { id: 'mcp', group: 'tools', heading: false, parts: [{ id: 'mcp', demo: 'block' }] },
  {
    id: 'permissions',
    group: 'permissions',
    heading: false,
    parts: [{ id: 'permissions', demo: 'block' }],
  },
  {
    id: 'remoteKernel',
    group: 'remoteKernel',
    heading: false,
    parts: [{ id: 'remoteKernel', demo: 'block' }],
  },
  {
    id: 'advanced',
    group: 'advanced',
    heading: true,
    parts: [
      { id: 'developer', demo: 'block' },
      { id: 'demoMode', demo: 'allow', needsPasscode: true },
    ],
  },
]

/** The App tab's sections as they render; one whose parts are all hidden is left out whole. */
export function appSettingsSections(state: {
  demoMode: boolean
  hasDemoPasscode: boolean
}): AppSettingsSectionLayout[] {
  return SECTIONS.map((section) => ({
    id: section.id,
    group: section.group,
    heading: section.heading,
    parts: section.parts
      .filter((part) => !(state.demoMode && part.demo === 'hide'))
      .map((part) => ({
        id: part.id,
        blocked: state.demoMode && part.demo === 'block',
        disabled: !!part.needsPasscode && !state.hasDemoPasscode,
      })),
  })).filter((section) => section.parts.length > 0)
}

/** The rail's groups in order; one left with no visible sections is left out whole. */
export function appSettingsGroups(sections: AppSettingsSectionLayout[]): AppSettingsGroupLayout[] {
  const groups: AppSettingsGroupLayout[] = []
  for (const section of sections) {
    const last = groups.at(-1)
    if (last?.id === section.group) last.sections.push(section)
    else groups.push({ id: section.group, sections: [section] })
  }
  return groups
}
