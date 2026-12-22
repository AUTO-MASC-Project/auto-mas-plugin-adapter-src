import type { FieldCondition } from '@auto-mas/plugin-sdk/server/fields'
import { defaultGameClock, serverClock, type GameClock } from '@auto-mas/plugin-sdk/server/game-clock'
import type { Field, FormSection, Input } from '@auto-mas/plugin-sdk/server/ui'
import { isSrcStageKey, srcStageLabel, type SrcStageSource } from './src-stage-options.ts'

/** Server codes are what SRC stores in `Alas.Emulator.PackageName`. */
export const srcServers = [
  { value: 'CN-Official', label: '国服（官服）' },
  { value: 'CN-Bilibili', label: '国服（B 服）' },
  { value: 'VN-Official', label: '越南服' },
  { value: 'OVERSEA-America', label: '国际服（美服）' },
  { value: 'OVERSEA-Asia', label: '国际服（亚服）' },
  { value: 'OVERSEA-Europe', label: '国际服（欧服）' },
  { value: 'OVERSEA-TWHKMO', label: '国际服（港澳台服）' },
] as const

const clocks: Partial<Record<string, GameClock>> = {
  'CN-Official': serverClock('国服', 8, 4),
  'CN-Bilibili': serverClock('国服', 8, 4),
  'VN-Official': serverClock('越南服', 8, 4),
  'OVERSEA-America': serverClock('美服', -5, 4),
  'OVERSEA-Asia': serverClock('亚服', 8, 4),
  'OVERSEA-Europe': serverClock('欧服', 1, 4),
  'OVERSEA-TWHKMO': serverClock('港澳台服', 8, 4),
}

/** The account server's daily reset; unset or unknown servers keep the default (UTC+8 04:00). */
export function srcGameClock({ account }: Readonly<{ account: Input }>): GameClock {
  return typeof account.server === 'string' ? clocks[account.server] ?? defaultGameClock : defaultGameClock
}

const channels = [{ value: 'Relic', label: '遗器' }, { value: 'Materials', label: '材料' }, { value: 'Ornament', label: '饰品' }] as const
const keep = { value: '-', label: '沿用原生配置' }
const skip = { value: '-', label: '不执行' }

const overriding: FieldCondition = { key: 'stageOverride', equals: true }

/** A stage override field: the stages come from the installation, the sentinel stays a static option. */
function stageField(key: string, label: string, source: SrcStageSource, sentinel: typeof keep | typeof skip, hint?: string): Field {
  return { key, label, kind: 'select', default: '-', options: [sentinel], source, sourceBy: 'scriptId', visibleWhen: overriding, ...hint ? { hint } : {} }
}

const stageSection = '关卡覆写'

export const srcAccountFields: Field[] = [
  { key: 'server', label: '游戏服务器', level: 2, kind: 'select', default: '', section: '登录凭证',
    options: [{ value: '', label: '沿用原生配置' }, ...srcServers.map(({ value, label }) => ({ value, label }))],
    hint: '运行时写入 SRC 的 PackageName，SRC 据此启动对应的游戏包。' },
  ...([
    { key: 'stageOverride', label: '覆写关卡设置', kind: 'boolean', default: false,
      hint: '开启后运行时临时覆盖原生档案的关卡与开拓力设置并关闭养成规划，结束后还原。' },
    { key: 'stageChannel', label: '每日副本刷取类型', kind: 'select', default: 'Relic', options: [...channels], visibleWhen: overriding },
    stageField('stageRelic', '遗器关卡', 'src.stages.relic', keep),
    stageField('stageMaterials', '材料关卡', 'src.stages.materials', keep, '凝滞虚影只在刷取类型为材料时使用，不会写入双倍材料关卡。'),
    stageField('stageOrnament', '饰品关卡', 'src.stages.ornament', keep),
    stageField('stageEchoOfWar', '历战余响', 'src.stages.echo', skip),
    stageField('stageUniverse', '模拟宇宙', 'src.stages.universe', skip),
    { key: 'stageReservePower', label: '使用储备开拓力', kind: 'boolean', default: false, visibleWhen: overriding },
    { key: 'stageUseFuel', label: '使用燃料', kind: 'boolean', default: false, visibleWhen: overriding },
    { key: 'stageFuelReserve', label: '保留燃料数量', kind: 'number', default: 5, min: 0, max: 9999, step: 1, visibleWhen: overriding },
  ] as Field[]).map(field => ({ ...field, section: stageSection, plannable: true })),
]

export const srcAccountSections: FormSection[] = [
  { title: stageSection, level: 2, description: '只作用于本账号，关闭时完全沿用 SRC 原生档案。', collapsed: true },
]

export type SrcStage = {
  channel: typeof channels[number]['value']
  relic: string; materials: string; ornament: string; echoOfWar: string; universe: string
  reservePower: boolean; useFuel: boolean; fuelReserve: number
}

export type SrcAccount = { server?: typeof srcServers[number]['value']; stage?: SrcStage }

function pick<T extends string>(input: Input, key: string, options: readonly { value: T }[], fallback: T, label: string): T {
  const value = input[key]
  if (value === undefined || value === null || value === '') return fallback
  const found = options.find(option => option.value === value)
  if (!found) throw new Error(`${label}无效`)
  return found.value
}

/**
 * A stage key or the `-` sentinel. Membership is not checked here: the host checks newly chosen values against the
 * installation's stages when the account is saved, and stored values stay valid after SRC drops a stage.
 */
function stageValue(input: Input, key: string, label: string) {
  const value = input[key]
  if (value === undefined || value === null || value === '' || value === '-') return '-'
  if (!isSrcStageKey(value)) throw new Error(`${label}无效`)
  return value
}

function flag(input: Input, key: string, label: string) {
  const value = input[key]
  if (value === undefined || value === null || value === '') return false
  if (typeof value !== 'boolean') throw new Error(`${label}必须是开关`)
  return value
}

/** Reads and validates the account's SRC options. Missing keys keep the native settings, which is how accounts saved earlier behave. */
export function srcAccount(input: Input): SrcAccount {
  const server = input.server === undefined || input.server === null || input.server === ''
    ? undefined : pick(input, 'server', srcServers, srcServers[0].value, '游戏服务器')
  if (input.stageOverride === undefined || input.stageOverride === null || input.stageOverride === false) return { server }
  if (input.stageOverride !== true) throw new Error('覆写关卡设置必须是开关')
  const raw = input.stageFuelReserve
  const fuelReserve = raw === undefined || raw === null || raw === '' ? 5 : Number(raw)
  if (!Number.isInteger(fuelReserve) || fuelReserve < 0 || fuelReserve > 9999) throw new Error('保留燃料数量必须是 0–9999 之间的整数')
  const stage: SrcStage = {
    channel: pick(input, 'stageChannel', channels, 'Relic', '每日副本刷取类型'),
    relic: stageValue(input, 'stageRelic', '遗器关卡'),
    materials: stageValue(input, 'stageMaterials', '材料关卡'),
    ornament: stageValue(input, 'stageOrnament', '饰品关卡'),
    echoOfWar: stageValue(input, 'stageEchoOfWar', '历战余响'),
    universe: stageValue(input, 'stageUniverse', '模拟宇宙'),
    reservePower: flag(input, 'stageReservePower', '使用储备开拓力'),
    useFuel: flag(input, 'stageUseFuel', '使用燃料'),
    fuelReserve,
  }
  return { server, stage }
}

/** Normalizes the saved account form. */
export function prepareSrcAccount(input: Input): Input {
  const { server, stage } = srcAccount(input)
  const result: Input = { ...input, server: server ?? '' }
  if (input.stageFuelReserve !== undefined && input.stageFuelReserve !== null && input.stageFuelReserve !== '') {
    result.stageFuelReserve = stage?.fuelReserve ?? Number(input.stageFuelReserve)
  }
  return result
}

function object(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('SRC 原生配置结构无法识别')
  return value as Input
}

function section(parent: Input, key: string) {
  if (!Object.hasOwn(parent, key)) parent[key] = {}
  return object(parent[key])
}

/** Same edits as the original's `_apply_src_quick_config`. */
export function applySrcStage(config: Input, stage: SrcStage) {
  const dungeon = section(config, 'Dungeon')
  const ornament = section(config, 'Ornament')
  section(dungeon, 'PlannerTarget').Enable = false
  const power = { ExtractReservedTrailblazePower: stage.reservePower, UseFuel: stage.useFuel, FuelOnlyPlanner: false, FuelReserve: stage.fuelReserve }
  dungeon.TrailblazePower = { ...power }
  ornament.TrailblazePower = { ...power }
  section(dungeon, 'Scheduler').Enable = true
  const settings = section(dungeon, 'Dungeon')
  const main = stage.channel === 'Relic' ? stage.relic : stage.channel === 'Materials' ? stage.materials : '-'
  if (main !== '-') settings.Name = main
  if (!stage.materials.startsWith('Stagnant_Shadow') && stage.materials !== '-') settings.NameAtDoubleCalyx = stage.materials
  if (stage.relic !== '-') settings.NameAtDoubleRelic = stage.relic
  const ornamentSettings = section(ornament, 'Ornament')
  if (stage.channel === 'Ornament') {
    section(ornament, 'Scheduler').Enable = true
    ornamentSettings.UseStamina = true
  } else ornamentSettings.UseStamina = false
  if (stage.ornament !== '-') ornamentSettings.Dungeon = stage.ornament
  const weekly = section(config, 'Weekly')
  section(weekly, 'Scheduler').Enable = stage.echoOfWar !== '-'
  if (stage.echoOfWar !== '-') section(weekly, 'Weekly').Name = stage.echoOfWar
  const rogue = section(config, 'Rogue')
  section(rogue, 'Scheduler').Enable = stage.universe !== '-'
  if (stage.universe !== '-') section(rogue, 'RogueWorld').World = stage.universe
}

/** The run settings the original wrote before every run (`set_src`). */
export function applySrcRunSettings(config: Input, account: SrcAccount, serial?: string) {
  const alas = section(config, 'Alas')
  const emulator = section(alas, 'Emulator')
  if (serial) emulator.Serial = serial
  emulator.GameClient = 'android'
  if (account.server) {
    emulator.PackageName = account.server
    emulator.GameLanguage = 'cn'
  }
  emulator.AdbRestart = true
  section(alas, 'Error').Restart = 'game'
  section(alas, 'Optimization').WhenTaskQueueEmpty = 'close_game'
  if (account.stage) applySrcStage(config, account.stage)
}

const stageLabel = (key: string) => key === '-' ? undefined : srcStageLabel(key) ?? key

export function srcAccountTags(account: Input, profile: string) {
  const tags: { text: string; tone?: 'info' | 'primary' | 'success' | 'warning' }[] = [{ text: `档案：${profile}`, tone: 'primary' }]
  let parsed: SrcAccount
  try { parsed = srcAccount(account) } catch { return [...tags, { text: '配置无效', tone: 'warning' as const }] }
  if (parsed.server) tags.push({ text: srcServers.find(item => item.value === parsed.server)!.label, tone: 'info' })
  const stage = parsed.stage
  if (stage) {
    const main = stage.channel === 'Relic' ? stage.relic : stage.channel === 'Materials' ? stage.materials : stage.ornament
    tags.push({ text: `关卡：${stageLabel(main) ?? '沿用原生'}`, tone: 'info' })
    tags.push({ text: `周本：${stageLabel(stage.echoOfWar) ?? '不执行'}`, tone: 'info' })
    tags.push({ text: `模拟宇宙：${stageLabel(stage.universe) ?? '不执行'}`, tone: 'info' })
  }
  return tags
}

function record(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

/** Maps a migrated AUTO-MAS SRC script or account. Credentials and the MAS-managed config copies are not carried over. */
export function srcFromLegacy(legacy: { type: string; config: Input }, scope: 'script' | 'account'): Input {
  if (!/^Src(?:User)?Config$/u.test(legacy.type)) return {}
  const info = record(legacy.config.Info)
  if (scope === 'script') {
    const path = typeof info.Path === 'string' ? info.Path.trim().replace(/[\\/]+$/u, '') : ''
    return path && !path.includes('[redacted]') ? { command: `${path}\\src.exe` } : {}
  }
  const result: Input = {}
  if (srcServers.some(item => item.value === info.Server)) result.server = info.Server
  const stage = record(legacy.config.Stage)
  if (!Object.keys(stage).length) return result
  const values: Input = {
    stageOverride: info.IfQuickConfig !== false,
    stageChannel: stage.Channel, stageRelic: stage.Relic, stageMaterials: stage.Materials, stageOrnament: stage.Ornament,
    stageEchoOfWar: stage.EchoOfWar, stageUniverse: stage.SimulatedUniverseWorld,
    stageReservePower: stage.ExtractReservedTrailblazePower, stageUseFuel: stage.UseFuel, stageFuelReserve: stage.FuelReserve,
  }
  for (const [key, value] of Object.entries(values)) {
    try {
      srcAccount({ stageOverride: true, [key]: value })
      if (value !== undefined && value !== null) result[key] = value
    } catch { /* skip values the original stored that this version does not know */ }
  }
  return result
}
