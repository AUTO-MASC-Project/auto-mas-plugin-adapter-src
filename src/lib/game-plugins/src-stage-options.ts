import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FieldOption } from '@auto-mas/plugin-sdk/server/fields'
import type { OptionContext, OptionSourceSpec } from '@auto-mas/plugin-sdk/server/option-sources'
import { srcStages } from './src-stages.ts'

/** Stage kinds by key prefix, in the order SRC lists them; the title is the option group. */
const kinds = [
  ['Cavern_of_Corrosion_', '侵蚀隧洞', 'Cavern of Corrosion'],
  ['Calyx_Golden_', '拟造花萼（金）', 'Calyx (Golden)'],
  ['Calyx_Crimson_', '拟造花萼（赤）', 'Calyx (Crimson)'],
  ['Stagnant_Shadow_', '凝滞虚影', 'Stagnant Shadow'],
  ['Divergent_Universe_', '饰品提取', 'Ornament Extraction'],
  ['Echo_of_War_', '历战余响', 'Echo of War'],
  ['Simulated_Universe_World_', '模拟宇宙', 'Simulated Universe'],
] as const

type Kind = typeof kinds[number][0]

/** Where each source reads its keys in `args.json` (`<task>.<group>.<argument>`); labels sit at `<group>.<argument>` in `zh-CN.json`. */
const stageSources = {
  'src.stages.relic': { path: ['Dungeon', 'Dungeon', 'Name'], prefixes: ['Cavern_of_Corrosion_'] },
  'src.stages.materials': { path: ['Dungeon', 'Dungeon', 'Name'], prefixes: ['Calyx_Golden_', 'Calyx_Crimson_', 'Stagnant_Shadow_'] },
  'src.stages.ornament': { path: ['Ornament', 'Ornament', 'Dungeon'], prefixes: ['Divergent_Universe_'] },
  'src.stages.echo': { path: ['Weekly', 'Weekly', 'Name'], prefixes: ['Echo_of_War_'] },
  'src.stages.universe': { path: ['Rogue', 'RogueWorld', 'World'], prefixes: ['Simulated_Universe_World_'] },
} satisfies Record<string, { path: [string, string, string]; prefixes: Kind[] }>

export type SrcStageSource = keyof typeof stageSources

export const srcStageSourceNames = Object.keys(stageSources) as SrcStageSource[]

const stageKey = /^[A-Za-z0-9_]{1,160}$/u

/** True for values that look like an SRC stage key; membership is checked by the host against the option source. */
export function isSrcStageKey(value: unknown): value is string {
  return typeof value === 'string' && stageKey.test(value)
}

/** Label from the built-in table of known stages, used when the installation's translation is missing. */
export function srcStageLabel(key: string) {
  return srcStages.find(([id]) => id === key)?.[1]
}

function option(value: string, label: string | undefined, english?: string): FieldOption {
  const [, group, englishGroup] = kinds.find(([prefix]) => value.startsWith(prefix)) ?? []
  return { value, label: label || srcStageLabel(value) || value, ...group ? { group } : {},
    ...english ? { translations: { en: { label: english, ...englishGroup ? { group: englishGroup } : {} } } } : {} }
}

function sortByKind(options: FieldOption[]) {
  const rank = (option: FieldOption) => kinds.findIndex(([prefix]) => String(option.value).startsWith(prefix))
  return options.map((option, index) => ({ option, index }))
    .sort((left, right) => rank(left.option) - rank(right.option) || left.index - right.index).map(({ option }) => option)
}

function fallbackFor(prefixes: readonly string[]) {
  return sortByKind(srcStages.filter(([key]) => prefixes.some(prefix => key.startsWith(prefix))).map(([key, label]) => option(key, label)))
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

async function readJson(file: string) {
  return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, '')) as unknown
}

export function srcStageFiles(installRoot: string) {
  const config = join(installRoot, 'module', 'config')
  return { args: join(config, 'argument', 'args.json'), i18n: join(config, 'i18n', 'zh-CN.json'), english: join(config, 'i18n', 'en-US.json') }
}

/** Reads one stage list from the installation: keys from `args.json`, Chinese labels from `zh-CN.json`, English ones from `en-US.json`. */
export async function readSrcStages(installRoot: string, name: SrcStageSource, stale?: (message: string) => void): Promise<FieldOption[]> {
  const { path, prefixes } = stageSources[name]
  const files = srcStageFiles(installRoot)
  let args: unknown
  try { args = await readJson(files.args) } catch (error) { throw new Error('无法读取 SRC 的选项定义文件 module/config/argument/args.json', { cause: error }) }
  const list = record(path.reduce<unknown>((node, key) => record(node)?.[key], args))?.option
  if (!Array.isArray(list)) throw new Error(`SRC 的选项定义中没有 ${path.join('.')} 的可选项，可能是 SRC 版本不受支持`)
  const keys = [...new Set(list.filter(isSrcStageKey))].filter(key => prefixes.some(prefix => key.startsWith(prefix)))
  if (!keys.length) throw new Error(`SRC 的选项定义中 ${path.join('.')} 没有可识别的关卡`)
  const labelsIn = async (file: string) => {
    const texts = record(path.slice(1).reduce<unknown>((node, key) => record(node)?.[key], await readJson(file))) ?? {}
    return (key: string) => typeof texts[key] === 'string' ? texts[key].trim() : undefined
  }
  let label: (key: string) => string | undefined = () => undefined
  try {
    label = await labelsIn(files.i18n)
  } catch {
    stale?.('无法读取 SRC 的中文名称文件，部分关卡以内置名称或代号显示')
  }
  // Only the English console shows these, so an installation without them needs no warning.
  const english = await labelsIn(files.english).catch(() => () => undefined)
  return sortByKind(keys.map(key => option(key, label(key), english(key))))
}

/** The stage option sources (docs/contracts/options.md §3.2), keyed by the installation folder. */
export function srcStageOptionSources(installRoot: (context: OptionContext) => Promise<string>): Record<SrcStageSource, OptionSourceSpec> {
  const files = async (context: OptionContext) => {
    return Object.values(srcStageFiles(await installRoot(context)))
  }
  return Object.fromEntries(srcStageSourceNames.map((name): [SrcStageSource, OptionSourceSpec] => [name, {
    localFormat: true,
    fallback: fallbackFor(stageSources[name].prefixes),
    cache: { key: installRoot, watch: files },
    resolve: async context => readSrcStages(await installRoot(context), name, context.stale),
  }])) as Record<SrcStageSource, OptionSourceSpec>
}
