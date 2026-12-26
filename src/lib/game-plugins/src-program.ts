import { join } from 'node:path'
import type { InstallationProvider, InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
import { existingPath } from '@auto-mas/plugin-sdk/server/native-program'

/** SRC 的脚本程序类型。 */
export const srcKind = 'src'
export type SrcInstallation = Pick<InstallationSnapshot, 'path'> | undefined

/** The program and folder of the selected script program. */
export async function srcProgram(installation: SrcInstallation) {
  if (!installation?.path) throw new Error('请选择 SRC（在「脚本程序」页登记）')
  const command = await existingPath(join(installation.path, 'src.exe'), 'SRC 的 src.exe')
  return { command, installRoot: installation.path }
}

/** Without an updater: src.exe updates its own code with git when it starts, and no release has a package to install. */
export const srcProvider: InstallationProvider = {
  label: 'SRC（StarRailCopilot）', pathKind: 'directory', pathHint: '选择含 src.exe 的目录。SRC 启动时自行更新。',
  async inspect(path) {
    await existingPath(join(path, 'src.exe'), 'src.exe')
    await existingPath(join(path, 'module', 'config'), 'SRC 的 module/config 目录', true)
    return { name: 'SRC' }
  },
}
