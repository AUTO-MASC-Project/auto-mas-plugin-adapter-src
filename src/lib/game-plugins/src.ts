import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import { runLogger } from '@auto-mas/plugin-sdk/server/logging'
import type { AdapterSpec } from '@auto-mas/plugin-sdk/server/adapters'
import type { Script } from '@auto-mas/plugin-sdk/server/execution'
import type { OptionContext } from '@auto-mas/plugin-sdk/server/option-sources'
import type { Field, Input } from '@auto-mas/plugin-sdk/server/ui'
import { closeRunningPrograms, existingPath, optionalText, runObservedProcess, windowsOnly, type NativeObservation } from '@auto-mas/plugin-sdk/server/native-program'
import { nativeConfigurationComponents, readNativeConfigurationFile, type NativeConfigurationSource } from '@auto-mas/plugin-sdk/server/native-config'
import { describeSrcStages, srcSettingsFields } from './src-settings.ts'
import { prepareSrcAccount, srcAccount, srcAccountFields, srcAccountSections, srcAccountTags as srcAccountDisplay, srcFromLegacy, srcGameClock, srcRunOverride } from './src-account.ts'
import { observeSrcLog, parseSrcTaskLog } from './src-log.ts'
import { srcStageOptionSources, srcStageSourceNames } from './src-stage-options.ts'
import { srcKind, srcProgram, type SrcInstallation } from './src-program.ts'
import { patchSrcJson, srcIdle, srcPrograms } from './src-runtime.ts'

function profileName(input: Input) {
  const name = optionalText(input, 'profile') || 'src'
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,95}$/u.test(name) || /^(?:template|con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(name)) {
    throw new Error('SRC 原生档案名称无效')
  }
  return /^src$/iu.test(name) ? 'src' : name
}

async function srcProfiles(root: string) {
  const directory = join(root, 'config')
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('SRC 配置目录无效')
  return (await readdir(directory, { withFileTypes: true })).flatMap(entry => {
    if (!entry.isFile() || !entry.name.endsWith('.json')) return []
    const profile = entry.name.slice(0, -5)
    try {
      if (profileName({ profile }) !== profile) return []
      return [{ label: profile, value: profile }]
    } catch { return [] }
  }).sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'))
}

export async function srcNativeConfiguration(_config: Input, input: Input, installation: SrcInstallation): Promise<NativeConfigurationSource & { file: string }> {
  const { command, installRoot: root } = await srcProgram(installation)
  const name = profileName(input)
  const file = `${name}.json`
  const additionalPrograms = [join(root, 'toolkit', 'python.exe')]
  const files = name === 'src' ? [file, 'deploy.yaml'] : [file]
  return { root, directory: join(root, 'config'), file, files, command, open: false, additionalPrograms }
}

function object(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : {}
}

function startupLists(value: unknown, depth = 0): unknown[] {
  if (depth > 4) return []
  const entries = Object.entries(object(value))
  return entries.flatMap(([name, child]) => name === 'Run' ? [child] : startupLists(child, depth + 1))
}

export async function srcSettings(root: string, name = 'src') {
  let native: Input
  let startup: unknown[]
  try {
    const directory = join(root, 'config')
    const [profile, deployment] = await Promise.all([
      readNativeConfigurationFile({ root, directory, file: `${name}.json` }),
      name === 'src' ? readNativeConfigurationFile({ root, directory, file: 'deploy.yaml' }) : Promise.resolve(''),
    ])
    native = object(JSON.parse(profile.replace(/^\uFEFF/u, '')))
    startup = startupLists(parse(deployment, { maxAliasCount: 25 }))
  } catch (error) { throw new Error('无法读取 SRC 原生配置。请先初始化 SRC 并保存配置。', { cause: error }) }
  if (name === 'src' && (startup.length !== 1 || !Array.isArray(startup[0]) || startup[0].length !== 1 || startup[0][0] !== 'src')) {
    throw new Error('请在 SRC 中将启动时自动运行的配置设为 src，且只自动启动这一个配置')
  }
  const alas = object(native.Alas)
  const serial = object(alas.Emulator).Serial
  if (typeof serial !== 'string' || !serial.trim() || /^auto$/iu.test(serial)) throw new Error('请在 SRC 中设置明确的 ADB 设备地址')
  return { serial: serial.trim(), native }
}

export async function srcNativePreview(installation: SrcInstallation, input: Input) {
  const { installRoot } = await srcProgram(installation)
  const name = profileName(input)
  const { serial, native } = await srcSettings(installRoot, name)
  return [
    { label: '原生配置', value: name },
    { label: 'ADB 设备', value: /^[a-z0-9_.:\[\]%-]{1,160}$/iu.test(serial) ? serial : '请在 SRC 中核对设备' },
    { label: '程序启动', value: name === 'src' ? '自动运行 src' : '使用命令行指定档案' },
    { label: '任务队列为空', value: '关闭游戏' },
    ...describeSrcStages(native),
  ]
}

export function srcObservation(log: (line: string) => void, name = 'src'): NativeObservation {
  let waiting = false
  let started = false
  let failure: string | undefined
  return {
    consume(line, source) {
      if (source !== 'file' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{1,6} /u.test(line)) return
      if (/Request human takeover/iu.test(line)) failure ??= 'SRC 需要用户接管'
      else if (/\bCRITICAL\b|Please switch to a supported page before starting SRC/iu.test(line)
        || line.toLowerCase().includes(`[${name.toLowerCase()}] exited`)) failure ??= line.slice(0, 400)
      if (/Scheduler:\s*Start task\s/iu.test(line)) started = true
      if (/\bClose game during wait\s*$/iu.test(line)) waiting = true
    },
    get complete() { return waiting || failure !== undefined },
    finish(processError) {
      if (failure) throw new Error(failure)
      if (processError) throw processError
      if (!waiting) throw new Error('SRC 退出前未报告本轮队列进入等待')
      log(started ? 'SRC 本轮已到达原生队列等待' : 'SRC 本轮无到期任务')
    },
  }
}

export async function srcLaunch(installation: SrcInstallation, account: Input, target?: unknown) {
  const program = await srcProgram(installation)
  const root = program.installRoot
  const name = profileName(account)
  const settings = await srcSettings(root, name)
  if (typeof target === 'string' && target && target.toLowerCase() !== settings.serial.toLowerCase()) {
    throw new Error('所选设备的 ADB 地址和 SRC 原生档案不同，请选择同一个设备')
  }
  const serial = settings.serial
  const logs = { directory: join(root, 'log'), filenames: new RegExp(`^\\d{4}-\\d{2}-\\d{2}_${name.split('_', 1)[0]}\\.txt$`, 'u') }
  if (name === 'src') return { ...program, serial, name, logs, args: [] }
  const [python, gui, reload] = await Promise.all([
    existingPath(join(root, 'toolkit', 'python.exe'), 'SRC 自带 Python'),
    existingPath(join(root, 'gui.py'), 'SRC 原生命令行入口'),
    lstat(join(root, 'config', 'reloadalas')).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    }),
  ])
  if (python.toLowerCase() !== join(root, 'toolkit', 'python.exe').toLowerCase() || gui.toLowerCase() !== join(root, 'gui.py').toLowerCase()) {
    throw new Error('SRC 安装包含重定向的命令行入口')
  }
  if (reload) throw new Error('SRC 有未完成的恢复任务，请先通过 SRC 界面处理')
  return { ...program, serial, name, logs, command: python, args: [gui, '--host', '127.0.0.1', '--run', name] }
}

const installRoot = async ({ installation }: OptionContext) => (await srcProgram(installation)).installRoot

const profileField: Field = { key: 'profile', label: 'SRC 原生档案', kind: 'select', source: 'src.profiles', sourceBy: 'scriptId',
  hint: '留空沿用 src。选择其它档案可使用独立的任务、设备和运行状态。' }

/**
 * Resolves the SRC launch for a run. With an emulator target the host device must match the profile serial;
 * `serial` is the prepared ADB serial at run time, otherwise the plan's static address is used when known
 * (managed emulators have none before preparation). Without an emulator target the profile serial is authoritative.
 */
export function srcRunConfiguration(script: Readonly<Script>, serial?: string) {
  const target = script.target
  const expected = target?.kind === 'emulator' ? serial ?? (target.emulator?.address || target.game?.address || undefined) : undefined
  return srcLaunch(script.installation, script.accountConfig as Input ?? {}, expected)
}

function srcAccountTags(_config: Input, account: Input) {
  return srcAccountDisplay(account, profileName(account))
}

export const src: AdapterSpec & { accountTags: typeof srcAccountTags } = {
  id: 'src', title: '崩坏：星穹铁道 · StarRailCopilot', group: '游戏专项', supports: windowsOnly,
  isolation: { mode: 'managed', idle: srcIdle },
  description: '运行账号选择的 SRC 原生档案，在其队列进入等待后结束本轮。',
  installation: { kinds: [srcKind], required: true },
  scriptFields: [],
  // A native profile carries the device it connects to.
  accountFields: [{ ...profileField, level: 3 }, ...srcAccountFields],
  accountSections: srcAccountSections,
  runDefaults: { attempts: 3, idleMinutes: 10 },
  // The server decides the clock, so it is not plannable; the stage fields are read from the merged run config.
  gameClock: srcGameClock,
  parseTaskLog: line => parseSrcTaskLog(line),
  observeLog: () => observeSrcLog(),
  fromLegacy: srcFromLegacy,
  accountTags: srcAccountTags,
  exceptions: [{
    kind: 'option.local-format', summary: '关卡列表从 SRC 的选项定义和中文名称文件读取，SRC 更新后可能暂时读不出来',
    reason: 'SRC 没有公开的关卡数据，只能解析它界面用的 args.json 与 zh-CN.json', scope: srcStageSourceNames,
  }, {
    kind: 'option.hardcoded', summary: '读不到 SRC 的关卡列表时，使用插件内置的关卡表',
    reason: '旧版或损坏的 SRC 安装没有可读的关卡定义', scope: srcStageSourceNames,
  }],
  optionSources: {
    'src.profiles': {
      cache: { key: installRoot, watch: async context => [join(await installRoot(context), 'config')] },
      resolve: async context => srcProfiles(await installRoot(context)),
    },
    ...srcStageOptionSources(installRoot),
  },
  targets: { supports: [{ kind: 'emulator' }, { kind: 'other', note: '由 SRC 按原生档案连接设备' }], games: ['starrail'] },
  detailComponents: script => [{
    type: 'metrics', title: 'SRC 原生运行配置', query: 'src.native.preview', queryInput: { scriptId: script.id },
    fixed: { scriptId: script.id }, fields: [profileField],
  }, {
    type: 'form', title: '编辑 SRC 原生任务配置', action: 'src.native.edit', fixed: { scriptId: script.id },
    fields: [profileField, ...srcSettingsFields,
      { key: 'confirmed', label: '确认修改当前 SRC 原生档案', kind: 'boolean', hint: '使用此安装的账号下次运行时会采用保存的设置。' }],
    submitLabel: '保存 SRC 原生配置',
  }, ...nativeConfigurationComponents('src', script, { open: false }).map(widget => {
    if (widget.action === 'src.native.backup') return { ...widget, fields: [profileField] }
    if (widget.action === 'src.native.restore') return {
      ...widget, fields: [profileField, ...widget.fields!.map(field => field.key === 'backupId'
        ? { ...field, sourceBy: 'profile', sourceInputs: ['scriptId'] } : field)],
    }
    return widget
  })],
  prepare: async (_input, _previous, context) => {
    await srcLaunch(context?.installation, {})
    return {}
  },
  prepareAccount: async (_script, input) => prepareSrcAccount(input),
  async validateAccount(script, account) {
    srcAccount(account)
    if (profileName(account) !== 'src') await srcLaunch(script.installation, account)
  },
  async validateRun(script) { await srcRunConfiguration(script) },
  async run(script, options) {
    const target = options.target
    const { command, installRoot: cwd, args, name, logs } = await srcRunConfiguration(script, target?.kind === 'emulator' ? target.adb.serial : undefined)
    if (!options.files) throw new Error('当前 MASuzuran 版本过旧，不支持托管 SRC 配置，请先更新 MASuzuran')
    const logger = runLogger(options)
    logger.debug(`SRC 档案：${name}`)
    await closeRunningPrograms(srcPrograms(cwd), { signal: options.signal, logger, executionTarget: script.executionTarget })
    await patchSrcJson(options.files, cwd, join(cwd, 'config', `${name}.json`),
      template => srcRunOverride(template, srcAccount(script.accountConfig as Input ?? {})))
    await runObservedProcess({ ...script, command, cwd, args }, options, logs, srcObservation(logger.info, name), { closeOnCompletion: true })
  },
}
