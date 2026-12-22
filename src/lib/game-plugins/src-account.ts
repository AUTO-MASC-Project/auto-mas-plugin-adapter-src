import { inheritsTemplate, overlay } from '@auto-mas/plugin-sdk/server/adapters'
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
const inherit = '沿用原生配置'
// A real value, not a sentinel for "keep": it turns the weekly or universe task off.
const skip = { value: '-', label: '不执行' }

/** A stage override field: the stages come from the installation; left empty it keeps the profile's stage. */
function stageField(key: string, label: string, source: SrcStageSource, options: { skip?: boolean; hint?: string } = {}): Field {
  return {
    key, label, kind: 'select', inherit, source, sourceBy: 'scriptId',
    ...options.skip ? { options: [skip] } : {}, ...options.hint ? { hint: options.hint } : {},
  }
}

const stageSection = '关卡覆写'

export const srcAccountFields: Field[] = [
  { key: 'server', label: '游戏服务器', level: 2, kind: 'select', inherit, section: '登录凭证',
    options: srcServers.map(({ value, label }) => ({ value, label })),
    hint: '运行时写入 SRC 的 PackageName，SRC 据此启动对应的游戏包。' },
  ...([
    { key: 'stageChannel', label: '每日副本刷取类型', kind: 'select', inherit, options: [...channels] },
    stageField('stageRelic', '遗器关卡', 'src.stages.relic'),
    stageField('stageMaterials', '材料关卡', 'src.stages.materials', { hint: '凝滞虚影只在刷取类型为材料时使用，不会写入双倍材料关卡。' }),
    stageField('stageOrnament', '饰品关卡', 'src.stages.ornament'),
    stageField('stageEchoOfWar', '历战余响', 'src.stages.echo', { skip: true }),
    stageField('stageUniverse', '模拟宇宙', 'src.stages.universe', { skip: true }),
    { key: 'stageReservePower', label: '使用储备开拓力', kind: 'boolean', inherit },
    { key: 'stageUseFuel', label: '使用燃料', kind: 'boolean', inherit },
    { key: 'stageFuelReserve', label: '保留燃料数量', kind: 'number', inherit, min: 0, max: 9999, step: 1 },
  ] as Field[]).map(field => ({ ...field, section: stageSection, plannable: true })),
]

export const srcAccountSections: FormSection[] = [
  { title: stageSection, level: 2, collapsed: true,
    description: '只作用于本账号。填写的项在运行时覆盖原生档案，留空沿用，结束后还原。填写了刷取类型或任一关卡时，本次运行还会关闭养成规划。' },
]

/** The overrides an account sets; a missing key keeps the native profile's value. `-` turns echo of war / universe off. */
export type SrcStage = Partial<{
  channel: typeof channels[number]['value']
  relic: string; materials: string; ornament: string; echoOfWar: string; universe: string
  reservePower: boolean; useFuel: boolean; fuelReserve: number
}>

export type SrcAccount = { server?: typeof srcServers[number]['value']; stage: SrcStage }

function pick<T extends string>(input: Input, key: string, options: readonly { value: T }[], label: string): T | undefined {
  const value = input[key]
  if (inheritsTemplate(value)) return undefined
  const found = options.find(option => option.value === value)
  if (!found) throw new Error(`${label}无效`)
  return found.value
}

/**
 * A stage key, or `-` where `skip` allows it. Membership is not checked here: the host checks newly chosen values
 * against the installation's stages when the account is saved, and stored values stay valid after SRC drops a stage.
 */
function stageValue(input: Input, key: string, label: string, skip = false) {
  const value = input[key]
  if (inheritsTemplate(value)) return undefined
  // Accounts saved before these fields became overrides hold the old "沿用原生配置" default '-'.
  if (!skip && value === '-') throw new Error(`${label}保存的是旧版的“沿用原生配置”，请在账号设置中清空「${label}」后重新保存`)
  if (!(skip && value === '-') && !isSrcStageKey(value)) throw new Error(`${label}无效`)
  return value
}

function flag(input: Input, key: string, label: string) {
  const value = input[key]
  if (inheritsTemplate(value)) return undefined
  if (typeof value !== 'boolean') throw new Error(`${label}必须是开关`)
  return value
}

function count(input: Input, key: string) {
  const value = input[key]
  if (inheritsTemplate(value)) return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0 || number > 9999) throw new Error('保留燃料数量必须是 0–9999 之间的整数')
  return number
}

/** Reads and validates the account's SRC options. Each field left empty keeps the native profile's setting. */
export function srcAccount(input: Input): SrcAccount {
  const values: SrcStage = {
    channel: pick(input, 'stageChannel', channels, '每日副本刷取类型'),
    relic: stageValue(input, 'stageRelic', '遗器关卡'),
    materials: stageValue(input, 'stageMaterials', '材料关卡'),
    ornament: stageValue(input, 'stageOrnament', '饰品关卡'),
    echoOfWar: stageValue(input, 'stageEchoOfWar', '历战余响', true),
    universe: stageValue(input, 'stageUniverse', '模拟宇宙', true),
    reservePower: flag(input, 'stageReservePower', '使用储备开拓力'),
    useFuel: flag(input, 'stageUseFuel', '使用燃料'),
    fuelReserve: count(input, 'stageFuelReserve'),
  }
  const stage = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as SrcStage
  return { server: pick(input, 'server', srcServers, '游戏服务器'), stage }
}

/** Normalizes the saved account form. */
export function prepareSrcAccount(input: Input): Input {
  const { stage } = srcAccount(input)
  const result: Input = { ...input }
  if (stage.fuelReserve !== undefined) result.stageFuelReserve = stage.fuelReserve
  return result
}

function record(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

/** The profile's current daily channel, so a stage set without a channel lands where the profile farms. */
function profileChannel(template: Input): SrcStage['channel'] {
  if (record(record(template.Ornament).Ornament).UseStamina === true) return 'Ornament'
  const name = record(record(template.Dungeon).Dungeon).Name
  if (typeof name !== 'string') return undefined
  if (name.startsWith('Cavern_of_Corrosion_')) return 'Relic'
  if (/^(?:Calyx_Golden_|Calyx_Crimson_|Stagnant_Shadow_)/u.test(name)) return 'Materials'
  return undefined
}

/** The original's `_apply_src_quick_config`, limited to the fields the account fills in, as an overlay on `template`. */
export function srcStageOverride(template: Input, stage: SrcStage): Input {
  const dungeon: Input = {}
  const ornament: Input = {}
  const result: Input = { Dungeon: dungeon, Ornament: ornament }
  const settings: Input = {}
  const ornamentSettings: Input = {}
  dungeon.Dungeon = settings
  ornament.Ornament = ornamentSettings
  const power = { ExtractReservedTrailblazePower: stage.reservePower, UseFuel: stage.useFuel, FuelReserve: stage.fuelReserve }
  // Run control, not an override: the growth planner would replace the stages chosen here, so it is turned off for
  // the run whenever the account chooses a channel or a stage, as the original did.
  if (stage.channel ?? stage.relic ?? stage.materials ?? stage.ornament) {
    dungeon.PlannerTarget = { Enable: false }
    Object.assign(power, { FuelOnlyPlanner: false })
  }
  dungeon.TrailblazePower = { ...power }
  ornament.TrailblazePower = { ...power }
  if (stage.channel) {
    dungeon.Scheduler = { Enable: true }
    ornamentSettings.UseStamina = stage.channel === 'Ornament'
    if (stage.channel === 'Ornament') ornament.Scheduler = { Enable: true }
  }
  const channel = stage.channel ?? profileChannel(template)
  const main = channel === 'Relic' ? stage.relic : channel === 'Materials' ? stage.materials : undefined
  if (main) settings.Name = main
  if (stage.materials && !stage.materials.startsWith('Stagnant_Shadow')) settings.NameAtDoubleCalyx = stage.materials
  if (stage.relic) settings.NameAtDoubleRelic = stage.relic
  if (stage.ornament) ornamentSettings.Dungeon = stage.ornament
  if (stage.echoOfWar) {
    result.Weekly = { Scheduler: { Enable: stage.echoOfWar !== '-' }, ...stage.echoOfWar !== '-' ? { Weekly: { Name: stage.echoOfWar } } : {} }
  }
  if (stage.universe) {
    result.Rogue = { Scheduler: { Enable: stage.universe !== '-' }, ...stage.universe !== '-' ? { RogueWorld: { World: stage.universe } } : {} }
  }
  return result
}

/** The run settings the original wrote before every run (`set_src`), plus the account's overrides, as an overlay on `template`. */
export function srcRunOverride(template: Input, account: SrcAccount): Input {
  // Run control: the client, restart and exit behaviour unattended runs need.
  const emulator: Input = { GameClient: 'android', AdbRestart: true }
  if (account.server) Object.assign(emulator, { PackageName: account.server, GameLanguage: 'cn' })
  const control = { Alas: { Emulator: emulator, Error: { Restart: 'game' }, Optimization: { WhenTaskQueueEmpty: 'close_game' } } }
  return overlay(srcStageOverride(template, account.stage), control)
}

const stageLabel = (key: string) => key === '-' ? '不执行' : srcStageLabel(key) ?? key

export function srcAccountTags(account: Input, profile: string) {
  const tags: { text: string; tone?: 'info' | 'primary' | 'success' | 'warning' }[] = [{ text: `档案：${profile}`, tone: 'primary' }]
  let parsed: SrcAccount
  try { parsed = srcAccount(account) } catch { return [...tags, { text: '配置无效', tone: 'warning' as const }] }
  if (parsed.server) tags.push({ text: srcServers.find(item => item.value === parsed.server)!.label, tone: 'info' })
  const { stage } = parsed
  const main = stage.channel === 'Relic' ? stage.relic : stage.channel === 'Materials' ? stage.materials
    : stage.channel === 'Ornament' ? stage.ornament : stage.relic ?? stage.materials ?? stage.ornament
  if (stage.channel) tags.push({ text: `刷取：${channels.find(item => item.value === stage.channel)!.label}`, tone: 'info' })
  if (main) tags.push({ text: `关卡：${stageLabel(main)}`, tone: 'info' })
  if (stage.echoOfWar) tags.push({ text: `周本：${stageLabel(stage.echoOfWar)}`, tone: 'info' })
  if (stage.universe) tags.push({ text: `模拟宇宙：${stageLabel(stage.universe)}`, tone: 'info' })
  return tags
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
  // Quick config off meant the run kept the native profile, which is what empty stage fields do now.
  if (!Object.keys(stage).length || info.IfQuickConfig === false) return result
  // The original's `-` kept the profile's stage for these three, which an empty field does now.
  const kept = (value: unknown) => value === '-' ? undefined : value
  const values: Input = {
    stageChannel: stage.Channel, stageRelic: kept(stage.Relic), stageMaterials: kept(stage.Materials), stageOrnament: kept(stage.Ornament),
    stageEchoOfWar: stage.EchoOfWar, stageUniverse: stage.SimulatedUniverseWorld,
    stageReservePower: stage.ExtractReservedTrailblazePower, stageUseFuel: stage.UseFuel, stageFuelReserve: stage.FuelReserve,
  }
  for (const [key, value] of Object.entries(values)) {
    if (inheritsTemplate(value)) continue
    try {
      srcAccount({ [key]: value })
      result[key] = value
    } catch { /* skip values the original stored that this version does not know */ }
  }
  return result
}
