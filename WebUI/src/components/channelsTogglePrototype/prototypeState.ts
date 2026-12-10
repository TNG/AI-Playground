// PROTOTYPE (throwaway): design options for the title-bar Channels control. Do not merge to main.
import { ref } from 'vue'

export const VARIANTS = [
  { key: 'A', name: 'Badge + status dot' },
  { key: 'B', name: 'Inline count + dot' },
  { key: 'C', name: 'Fill = state' },
  { key: 'D', name: 'Mini switch' },
] as const

export type VariantKey = (typeof VARIANTS)[number]['key']

export type PreviewState = { isOn: boolean; count: number; disabled: boolean }

export const PREVIEWS: { label: string; state: PreviewState | null }[] = [
  { label: 'live', state: null },
  { label: 'on · 2', state: { isOn: true, count: 2, disabled: false } },
  { label: 'off · 2', state: { isOn: false, count: 2, disabled: false } },
  { label: 'on · 1', state: { isOn: true, count: 1, disabled: false } },
  { label: 'off · 0 (disabled)', state: { isOn: false, count: 0, disabled: true } },
]

export const prototypeVariant = ref<VariantKey>('A')
export const prototypePreview = ref<PreviewState | null>(null)
export const prototypeEffective = ref<PreviewState>({ isOn: false, count: 0, disabled: true })
