/** Hide what the session registered but has not loaded: held-back and switched-off tools. */
export function hideCapabilityTools(
  session: {
    getActiveToolNames(): string[]
    setActiveToolsByName(names: string[]): void
  },
  resolution: { hiddenToolNames: string[] },
): void {
  if (resolution.hiddenToolNames.length === 0) return
  const hidden = new Set(resolution.hiddenToolNames)
  session.setActiveToolsByName(session.getActiveToolNames().filter((name) => !hidden.has(name)))
}
