export function localDateIso(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function spelledDate(now: Date): string {
  const spelled = now.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
  return `${spelled} (${localDateIso(now)})`
}

export function circumstancesSection(now: Date, contextWindow: number): string {
  return [
    `- Today is ${spelledDate(now)}. "Current", "latest" and "this week" mean as of this date,` +
      ' not as of your training data; put this year into searches for recent things.',
    `- Your context window holds about ${Math.round(contextWindow / 1024)}k tokens. Every page,` +
      ' file and tool result you read fills it, and once it is full your earlier steps are' +
      ' summarised and their details lost. Finish the task with the first sources that answer' +
      ' it; do not go after better sources or extra deliverables the user did not ask for.',
  ].join('\n')
}

export function dateChangedNote(now: Date): string {
  return `Today is now ${spelledDate(now)}; use this date from here on.`
}
