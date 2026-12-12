import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { CredentialVault, type EncryptedCredential } from '@auto-mas/plugin-sdk/server/community/vault'

/**
 * Temporary edits to SRC's own configuration files.
 *
 * The original injected each user's settings into SRC before a run and put the user's file back afterwards. We do
 * the same, but seal a record of what we changed first, so a crash or a power loss never leaves the edit behind:
 * the next run (or the plugin starting) reverts it, unless the user changed that value in the meantime.
 */

type Json = Record<string, unknown>
type Change = { path: string[]; had: boolean; before?: unknown; after: unknown; kept: number }
type Pending = { file: string; changes?: Change[]; text?: { before: string; after: string } }

let directory: string | undefined
let vault: CredentialVault | undefined

export function configureSrcRuntime(dataDir: string) {
  directory = join(dataDir, 'src-pending')
  vault = new CredentialVault(dataDir, 'plugin')
}

export function srcRuntimeVault() {
  if (!vault) throw new Error('SRC 专项尚未初始化')
  return vault
}

const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)

function pendingPath(file: string) {
  if (!directory) throw new Error('SRC 专项尚未初始化')
  return join(directory, `${digest(file.toLowerCase())}.json`)
}

async function replace(file: string, content: Buffer) {
  const temp = join(dirname(file), `.masc-${randomUUID()}.tmp`)
  const info = await lstat(file).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('SRC 配置不是普通文件')
  await writeFile(temp, content, { flag: 'wx', mode: info?.mode ?? 0o600 })
  try { await rename(temp, file) } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

function contained(root: string, file: string) {
  const rel = relative(root, file)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('SRC 配置文件必须位于安装目录内')
}

function diff(before: unknown, after: unknown, path: string[], changes: Change[], kept: number) {
  if (isObject(after)) {
    const known = isObject(before)
    for (const [key, value] of Object.entries(after)) {
      diff(known ? before[key] : undefined, value, [...path, key], changes, known && Object.hasOwn(before, key) ? path.length + 1 : kept)
    }
    return
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return
  changes.push({ path, had: before !== undefined, before, after, kept })
}

function walk(root: Json, path: string[]) {
  let node: unknown = root
  for (const key of path) node = isObject(node) ? node[key] : undefined
  return node
}

function revertJson(config: Json, changes: readonly Change[]) {
  for (const change of changes) {
    const parent = walk(config, change.path.slice(0, -1))
    const key = change.path.at(-1)!
    // Leave values that SRC or the user changed after our edit alone.
    if (!isObject(parent) || JSON.stringify(parent[key]) !== JSON.stringify(change.after)) continue
    if (change.had) parent[key] = change.before
    else {
      delete parent[key]
      for (let depth = change.path.length - 1; depth > change.kept; depth--) {
        const node = walk(config, change.path.slice(0, depth))
        if (!isObject(node) || Object.keys(node).length) break
        const owner = walk(config, change.path.slice(0, depth - 1))
        if (isObject(owner)) delete owner[change.path[depth - 1]]
      }
    }
  }
}

async function putBack(entry: Pending) {
  const current = await readFile(entry.file).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!current) return
  if (entry.text) {
    const text = current.toString('utf8')
    if (text.includes(entry.text.after)) await replace(entry.file, Buffer.from(text.replace(entry.text.after, () => entry.text!.before), 'utf8'))
    return
  }
  const config = JSON.parse(current.toString('utf8').replace(/^﻿/u, ''))
  if (!isObject(config)) return
  revertJson(config, entry.changes ?? [])
  await replace(entry.file, Buffer.from(JSON.stringify(config, null, 2) + '\n', 'utf8'))
}

async function record(file: string, entry: Pending, write: () => Promise<void>) {
  const path = pendingPath(file)
  await mkdir(directory!, { recursive: true })
  const sealed = await srcRuntimeVault().seal(`src-pending:${digest(file.toLowerCase())}`, JSON.stringify(entry))
  await writeFile(path, JSON.stringify(sealed), { mode: 0o600 })
  try { await write() } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  }
  let done = false
  return async () => {
    if (done) return
    done = true
    await putBack(entry)
    await unlink(path).catch(() => {})
  }
}

async function readRegular(root: string, file: string) {
  contained(root, file)
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('SRC 配置不是普通文件')
  return readFile(file)
}

/**
 * Applies `edit` to the parsed JSON profile and returns a function that reverts only the keys it changed. SRC
 * keeps rewriting the same file while it runs (schedules, counters), so the rest is left as SRC wrote it.
 */
export async function patchSrcJson(root: string, file: string, edit: (config: Json) => void): Promise<() => Promise<void>> {
  const original = await readRegular(root, file)
  const config = JSON.parse(original.toString('utf8').replace(/^﻿/u, ''))
  if (!isObject(config)) throw new Error('SRC 原生配置结构无法识别')
  const before = structuredClone(config)
  edit(config)
  const changes: Change[] = []
  diff(before, config, [], changes, 0)
  if (!changes.length) return async () => {}
  return record(file, { file, changes }, () => replace(file, Buffer.from(JSON.stringify(config, null, 2) + '\n', 'utf8')))
}

/** Replaces the first text matched by `pattern` and returns a function that restores it. */
export async function patchSrcText(root: string, file: string, pattern: RegExp, replacement: (matched: string) => string): Promise<() => Promise<void>> {
  const text = (await readRegular(root, file)).toString('utf8')
  const match = pattern.exec(text)
  if (!match) return async () => {}
  const after = replacement(match[0])
  if (after === match[0]) return async () => {}
  return record(file, { file, text: { before: match[0], after } }, () => replace(file, Buffer.from(text.replace(match[0], () => after), 'utf8')))
}

/** Puts back every edit an interrupted run left behind. Only call it while SRC is not running. */
export async function recoverSrcFiles(log?: (line: string) => void) {
  if (!directory) return
  const names = await readdir(directory).catch(() => [] as string[])
  for (const name of names) {
    if (!/^[0-9a-f]{64}\.json$/u.test(name)) continue
    const path = join(directory, name)
    try {
      const sealed = JSON.parse(await readFile(path, 'utf8')) as EncryptedCredential
      const entry = JSON.parse(await srcRuntimeVault().reveal(`src-pending:${name.slice(0, -5)}`, sealed)) as Pending
      if (typeof entry.file !== 'string' || !isAbsolute(entry.file) || !(entry.text || Array.isArray(entry.changes))) throw new Error('记录无效')
      await putBack(entry)
      await unlink(path)
      log?.('已还原上次中断的 SRC 临时配置')
    } catch (error) {
      log?.(`无法还原上次中断的 SRC 临时配置：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** The startup list in deploy.yaml: a session empties it so SRC opens without starting its queue. */
export const autoRunPattern = /^[ \t]*Run:[^\r\n]*(?:\r?\n[ \t]+-[^\r\n]*)*/mu
export const emptyAutoRun = (matched: string) => `${/^[ \t]*/u.exec(matched)![0]}Run: null`
