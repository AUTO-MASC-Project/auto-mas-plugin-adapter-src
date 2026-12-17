import { parseFields } from '@auto-mas/plugin-sdk/server/fields'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import { isSrcStageKey, srcStageLabel, type SrcStageSource } from './src-stage-options.ts'

const inherit = { value: '', label: '沿用原生配置' }
const disabled = { value: '-', label: '停用' }
const choices = {
  channel: [{ value: 'relic', label: '遗器' }, { value: 'material', label: '材料' }, { value: 'ornament', label: '饰品' }],
  reservePower: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }],
  useFuel: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }],
}

/** Stage fields: the stages come from the installation, the sentinels stay static options. `-` turns the task off. */
const stageSources = {
  relic: { source: 'src.stages.relic', disables: false },
  material: { source: 'src.stages.materials', disables: false },
  ornament: { source: 'src.stages.ornament', disables: false },
  weekly: { source: 'src.stages.echo', disables: true },
  universe: { source: 'src.stages.universe', disables: true },
} satisfies Record<string, { source: SrcStageSource; disables: boolean }>

type Choice = keyof typeof choices | keyof typeof stageSources

function option(key: keyof typeof choices, label: string): Field {
  return { key, label, kind: 'select', options: [inherit, ...choices[key]] }
}

// The edit form carries the script ID as a fixed input, which the stage sources are queried by.
function stage(key: keyof typeof stageSources, label: string): Field {
  const { source, disables } = stageSources[key]
  return { key, label, kind: 'select', options: disables ? [inherit, disabled] : [inherit], source, sourceBy: 'scriptId' }
}

export const srcSettingsFields: Field[] = [
  option('channel', '每日副本刷取类型'),
  stage('relic', '遗器关卡'),
  stage('material', '材料关卡'),
  stage('ornament', '饰品关卡'),
  stage('weekly', '历战余响'),
  stage('universe', '模拟宇宙'),
  option('reservePower', '使用储备开拓力'),
  option('useFuel', '使用燃料'),
  { key: 'fuelReserve', label: '保留燃料数量', kind: 'number', min: 0, max: 9999, step: 1,
    visibleWhen: { not: { key: 'useFuel', equals: 'off' } }, hint: '留空沿用原生配置。' },
]

export function describeSrcStages(config: Input) {
  const read = (parent: unknown): Input => parent && typeof parent === 'object' && !Array.isArray(parent) ? parent as Input : {}
  const stage = (key: unknown) => (typeof key === 'string' && srcStageLabel(key)) || '原生设置中未识别'
  const dungeon = read(config.Dungeon)
  const ornament = read(config.Ornament)
  const weekly = read(config.Weekly)
  const universe = read(config.Rogue)
  const ornamentSettings = read(ornament.Ornament)
  const dungeonSettings = read(dungeon.Dungeon)
  const dungeonEnabled = read(dungeon.Scheduler).Enable
  const usesOrnament = ornamentSettings.UseStamina === true
  function useSetting(value: unknown) { return typeof value === 'boolean' ? value ? '启用' : '停用' : '沿用原生默认' }
  function fuelReserve(value: unknown) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9999 ? value : '沿用原生默认'
  }
  function scheduled(config: Input, value: unknown) {
    return read(config.Scheduler).Enable === false ? '停用' : stage(value)
  }
  const power = read((usesOrnament ? ornament : dungeon).TrailblazePower)
  return [
    { label: '每日副本', value: usesOrnament ? scheduled(ornament, ornamentSettings.Dungeon) : dungeonEnabled === false ? '停用' : stage(dungeonSettings.Name) },
    { label: '遗器双倍关卡', value: stage(dungeonSettings.NameAtDoubleRelic) },
    { label: '材料双倍关卡', value: stage(dungeonSettings.NameAtDoubleCalyx) },
    { label: '历战余响', value: scheduled(weekly, read(weekly.Weekly).Name) },
    { label: '模拟宇宙', value: scheduled(universe, read(universe.RogueWorld).World) },
    { label: '使用储备开拓力', value: useSetting(power.ExtractReservedTrailblazePower) },
    { label: '使用燃料', value: useSetting(power.UseFuel) },
    { label: '保留燃料数量', value: fuelReserve(power.FuelReserve) },
  ]
}

function object(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('SRC 原生配置结构无法识别')
  return value as Input
}

function section(parent: Input, key: string) {
  if (!Object.hasOwn(parent, key)) parent[key] = {}
  return object(parent[key])
}

export function updateSrcSettings(raw: string, input: Input) {
  const config = object(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  applySrcSettings(config, parseFields(srcSettingsFields, input))
  return JSON.stringify(config, null, 2) + '\n'
}

/**
 * Writes the selected stage settings into a parsed SRC profile. `planner` also turns off the growth planner and
 * fuel-only planning, which the original did on every run so the chosen stages are not overridden.
 */
export function applySrcSettings(config: Input, input: Input, options: { planner?: boolean } = {}) {
  const selected: Partial<Record<Choice, string>> = {}
  for (const [key, options] of Object.entries(choices) as [keyof typeof choices, { value: string }[]][]) {
    const value = input[key]
    if (value === undefined || value === '') continue
    if (typeof value !== 'string' || !options.some(option => option.value === value)) throw new Error('SRC 配置包含无效的选项')
    selected[key] = value
  }
  // Only the key shape is checked here: the host checks native edits against src.stages.* (registered with the edit
  // form's fields), and account overrides on save.
  for (const [key, { disables }] of Object.entries(stageSources) as [keyof typeof stageSources, { disables: boolean }][]) {
    const value = input[key]
    if (value === undefined || value === '') continue
    if (!(disables && value === '-') && !isSrcStageKey(value)) throw new Error('SRC 配置包含无效的选项')
    selected[key] = value as string
  }
  const fuelReserve = input.fuelReserve
  if (fuelReserve !== undefined && (typeof fuelReserve !== 'number' || !Number.isInteger(fuelReserve) || fuelReserve < 0 || fuelReserve > 9999)) {
    throw new Error('保留燃料数量必须是 0–9999 之间的整数')
  }
  if (Object.keys(selected).length === 0 && fuelReserve === undefined) throw new Error('请选择要修改的 SRC 原生选项')

  const { relic, material, ornament, weekly, universe, reservePower, useFuel } = selected
  const selectedStages = [relic && 'relic', material && 'material', ornament && 'ornament'].filter(Boolean)
  const channel = selected.channel || (selectedStages.length === 1 ? selectedStages[0] : undefined)
  if (material?.startsWith('Stagnant_Shadow_') && channel !== 'material') {
    throw new Error('凝滞虚影只适用于日常材料副本，请将每日副本刷取类型设为材料')
  }
  if (channel || relic || material || ornament) {
    const dungeon = section(config, 'Dungeon')
    const settings = section(dungeon, 'Dungeon')
    const ornamentConfig = section(config, 'Ornament')
    const ornamentSettings = section(ornamentConfig, 'Ornament')
    if (channel) {
      section(dungeon, 'Scheduler').Enable = true
      ornamentSettings.UseStamina = channel === 'ornament'
      if (channel === 'ornament') section(ornamentConfig, 'Scheduler').Enable = true
    }
    const main = channel === 'relic' ? relic : channel === 'material' ? material : undefined
    if (main) settings.Name = main
    if (relic) settings.NameAtDoubleRelic = relic
    if (material && !material.startsWith('Stagnant_Shadow_')) settings.NameAtDoubleCalyx = material
    if (ornament) ornamentSettings.Dungeon = ornament
  }
  if (weekly) {
    const task = section(config, 'Weekly')
    section(task, 'Scheduler').Enable = weekly !== '-'
    if (weekly !== '-') section(task, 'Weekly').Name = weekly
  }
  if (universe) {
    const task = section(config, 'Rogue')
    section(task, 'Scheduler').Enable = universe !== '-'
    if (universe !== '-') section(task, 'RogueWorld').World = universe
  }
  if (reservePower || useFuel || fuelReserve !== undefined) {
    for (const kind of ['Dungeon', 'Ornament']) {
      const power = section(section(config, kind), 'TrailblazePower')
      if (reservePower) power.ExtractReservedTrailblazePower = reservePower === 'on'
      if (useFuel) power.UseFuel = useFuel === 'on'
      if (fuelReserve !== undefined) power.FuelReserve = fuelReserve
      if (options.planner) power.FuelOnlyPlanner = false
    }
  }
  if (options.planner) section(section(config, 'Dungeon'), 'PlannerTarget').Enable = false
}
