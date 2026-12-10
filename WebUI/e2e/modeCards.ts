import { onNvidiaMachine } from './hardware'

/** The mode option name that matches the Hardware Mode row's current text. */
export function modeOptionNameFor(rowText: string): string {
  if (/NVIDIA|CUDA/i.test(rowText)) return 'AI PLAYGROUND agent box for NVIDIA CUDA'
  if (/essentials/i.test(rowText)) return 'AI PLAYGROUND essentials'
  if (/agent box/i.test(rowText)) return 'AI PLAYGROUND agent box'
  return 'AI PLAYGROUND studio'
}

/** The mode's own short label, for asserting on the Hardware Mode row. */
export function modeLabelFor(optionName: string): RegExp {
  if (/essentials/.test(optionName)) return /essentials/i
  if (/NVIDIA/.test(optionName)) return /NVIDIA|CUDA/i
  if (/agent box/i.test(optionName)) return /agent box/i
  // The row's text content runs its parts together ("AI PLAYGROUNDstudio"), so no \b here.
  return /studio/i
}

/** The full-featured mode card — the CUDA one on an NVIDIA machine. */
export function fullModeCardName(): string {
  return onNvidiaMachine() ? 'AI PLAYGROUND agent box for NVIDIA CUDA' : 'AI PLAYGROUND agent box'
}
