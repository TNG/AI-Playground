import { modelName } from '@/lib/modelNames'

export type FamilyModel = { name: string; type: string; displayName?: string; quant?: string }

/** `chip` is the quant, plus the repo when another quant of the family has the same name. */
export type ModelQuant<T extends FamilyModel> = { entry: T; quant?: string; chip?: string }

export type ModelFamily<T extends FamilyModel> = {
  key: string
  family: string
  quants: ModelQuant<T>[]
  /** What clicking the family picks: the selected quant, else the first Q4, else the first. */
  defaultEntry: T
}

const Q4 = /^(UD-)?I?Q4/i

function chipLabel<T extends FamilyModel>(
  q: ModelQuant<T>,
  quants: ModelQuant<T>[],
): string | undefined {
  if (!q.quant) return undefined
  if (quants.filter((other) => other.quant === q.quant).length < 2) return q.quant
  const repo = q.entry.name.replace(/\\/g, '/').replace(/---/g, '/').split('/')[1]
  return repo ? `${q.quant} · ${repo}` : q.quant
}

/** One row per model: quants of the same family share it, across repos, in first-seen order. */
export function groupModelFamilies<T extends FamilyModel>(
  entries: readonly T[],
  selectedName?: string,
): ModelFamily<T>[] {
  const families = new Map<string, { family: string; quants: ModelQuant<T>[] }>()
  for (const entry of entries) {
    const { family, quant } = modelName(entry.name, entry)
    const key = `${entry.type}:${family.toLowerCase()}`
    const group = families.get(key) ?? { family, quants: [] }
    group.quants.push({ entry, quant })
    families.set(key, group)
  }
  return [...families].map(([key, { family, quants }]) => ({
    key,
    family,
    quants: quants.map((q) => ({ ...q, chip: chipLabel(q, quants) })),
    defaultEntry: (
      quants.find((q) => q.entry.name === selectedName) ??
      quants.find((q) => q.quant && Q4.test(q.quant)) ??
      quants[0]
    ).entry,
  }))
}
