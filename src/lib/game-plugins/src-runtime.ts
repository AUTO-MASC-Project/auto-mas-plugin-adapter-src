import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { ManagedFiles } from '@auto-mas/plugin-sdk/server/adapters'
import { assertWindowsProgramIdle } from '../../shared/game-plugins/native.ts'

/**
 * Temporary edits to SRC's own configuration files.
 *
 * The original injected each user's settings into SRC before a run and put the user's file back afterwards. We do
 * the same through the host's managed-files session: it seals a record before each change, undoes the edit when the
 * run ends and recovers it after a crash, leaving values that SRC or the user changed in the meantime alone.
 */

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

function contained(root: string, file: string) {
  const rel = relative(root, file)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('SRC 配置文件必须位于安装目录内')
}

/** Leaves of `after` that differ from `before`; objects are walked, anything else is one leaf. */
function diff(before: unknown, after: unknown, path: string[], leaves: [string[], unknown][]) {
  if (isObject(after)) {
    for (const [key, value] of Object.entries(after)) diff(isObject(before) ? before[key] : undefined, value, [...path, key], leaves)
    return
  }
  if (JSON.stringify(before) !== JSON.stringify(after)) leaves.push([path, after])
}

async function readRegular(root: string, file: string) {
  contained(root, file)
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('SRC 配置不是普通文件')
  return readFile(file)
}

/**
 * Applies `edit` to the parsed JSON profile and writes only the leaves it changed through `files`. SRC keeps
 * rewriting the same file while it runs (schedules, counters), so the host reverts only those leaves.
 */
export async function patchSrcJson(files: ManagedFiles, root: string, file: string, edit: (config: Json) => void) {
  const config = JSON.parse((await readRegular(root, file)).toString('utf8').replace(/^\uFEFF/u, ''))
  if (!isObject(config)) throw new Error('SRC 原生配置结构无法识别')
  const before = structuredClone(config)
  edit(config)
  const leaves: [string[], unknown][] = []
  diff(before, config, [], leaves)
  if (leaves.length) await files.patch(file, leaves, { format: 'json' })
}

/** SRC install folder owning a managed file: the parent of its `config` folder. */
function installRootOf(file: string) {
  const parts = file.split(/[\\/]/u)
  const index = parts.findLastIndex(part => /^config$/iu.test(part))
  return index > 0 ? parts.slice(0, index).join(sep) : undefined
}

/** SRC and its Alas backend (toolkit/python.exe) of one install. */
export async function assertSrcIdle(root: string, signal: AbortSignal) {
  await Promise.all([join(root, 'src.exe'), join(root, 'toolkit', 'python.exe')].map(program => assertWindowsProgramIdle(program, signal)))
}

/** Idle check before the host recovers edits left by a crashed run: SRC must not be running from that install. */
export async function srcIdle(files: string[]): Promise<true | string> {
  if (process.platform !== 'win32') return true
  for (const root of new Set(files.map(installRootOf).filter(root => root !== undefined))) {
    try { await assertSrcIdle(root, AbortSignal.timeout(10_000)) }
    catch (error) { return error instanceof Error ? error.message : String(error) }
  }
  return true
}
