import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FieldOption } from '@auto-mas/plugin-sdk/server/fields'
import type { OptionContext, OptionSourceSpec } from '@auto-mas/plugin-sdk/server/option-sources'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'
import { srcStages } from './src-stages.ts'

/** Stage kinds by key prefix, in the order SRC lists them; the title is the option group. */
const kinds = [
  ['Cavern_of_Corrosion_', '侵蚀隧洞'],
  ['Calyx_Golden_', '拟造花萼（金）'],
  ['Calyx_Crimson_', '拟造花萼（赤）'],
  ['Stagnant_Shadow_', '凝滞虚影'],
  ['Divergent_Universe_', '饰品提取'],
  ['Echo_of_War_', '历战余响'],
  ['Simulated_Universe_World_', '模拟宇宙'],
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

function groupOf(key: string) {
  return kinds.find(([prefix]) => key.startsWith(prefix))?.[1]
}

function option(value: string, label: string | undefined): FieldOption {
  const group = groupOf(value)
  return { value, label: label || srcStageLabel(value) || value, ...group ? { group } : {} }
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
  return { args: join(config, 'argument', 'args.json'), i18n: join(config, 'i18n', 'zh-CN.json') }
}

/** Reads one stage list from the installation: keys from `args.json`, Chinese labels from `zh-CN.json`. */
export async function readSrcStages(installRoot: string, name: SrcStageSource, stale?: (message: string) => void): Promise<FieldOption[]> {
  const { path, prefixes } = stageSources[name]
  const files = srcStageFiles(installRoot)
  let args: unknown
  try { args = await readJson(files.args) } catch (error) { throw new Error('无法读取 SRC 的选项定义文件 module/config/argument/args.json', { cause: error }) }
  const list = record(path.reduce<unknown>((node, key) => record(node)?.[key], args))?.option
  if (!Array.isArray(list)) throw new Error(`SRC 的选项定义中没有 ${path.join('.')} 的可选项，可能是 SRC 版本不受支持`)
  const keys = [...new Set(list.filter(isSrcStageKey))].filter(key => prefixes.some(prefix => key.startsWith(prefix)))
  if (!keys.length) throw new Error(`SRC 的选项定义中 ${path.join('.')} 没有可识别的关卡`)
  let labels: Record<string, unknown> = {}
  try {
    labels = record(path.slice(1).reduce<unknown>((node, key) => record(node)?.[key], await readJson(files.i18n))) ?? {}
  } catch {
    stale?.('无法读取 SRC 的中文名称文件，部分关卡以内置名称或代号显示')
  }
  return sortByKind(keys.map(key => option(key, typeof labels[key] === 'string' ? labels[key].trim() : undefined)))
}

/** The stage option sources (docs/contracts/options.md §3.2), keyed by the installation folder. */
export function srcStageOptionSources(installRoot: (config: Readonly<Input>) => Promise<string>): Record<SrcStageSource, OptionSourceSpec> {
  const files = async ({ config }: OptionContext) => {
    const { args, i18n } = srcStageFiles(await installRoot(config))
    return [args, i18n]
  }
  return Object.fromEntries(srcStageSourceNames.map((name): [SrcStageSource, OptionSourceSpec] => [name, {
    localFormat: true,
    fallback: fallbackFor(stageSources[name].prefixes),
    cache: { key: ({ config }) => installRoot(config), watch: files },
    resolve: async ({ config, stale }) => readSrcStages(await installRoot(config), name, stale),
  }])) as Record<SrcStageSource, OptionSourceSpec>
}
