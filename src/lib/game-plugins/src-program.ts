import { join } from 'node:path'
import { releaseInstaller, type CatalogEntry, type InstallationProvider, type InstallationSnapshot } from '@auto-mas/plugin-sdk/server/environment'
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

// The packages hold src.exe and its tools; its first start shows an installer that fetches the code.
const entry = (id: string, label: string, description: string, suffix: string): CatalogEntry => ({ id, label, description,
  github: { repository: 'LmeSzinc/StarRailCopilot', asset: name => new RegExp(`^StarRailCopilot_[\\d.]+_${suffix}\\.7z$`, 'iu').test(name) },
  setup: { program: 'src.exe', note: '在 SRC 窗口中选择语言和更新地区，点击「安装」，等它安装完成并启动后关闭 SRC。' } })

/** Without an updater: src.exe updates its own code with git when it starts. */
export const srcProvider: InstallationProvider = {
  label: 'SRC（StarRailCopilot）', pathKind: 'directory', pathHint: '选择含 src.exe 的目录。SRC 启动时自行更新。',
  async inspect(path) {
    await existingPath(join(path, 'src.exe'), 'src.exe')
    await existingPath(join(path, 'module', 'config'), 'SRC 的 module/config 目录', true)
    return { name: 'SRC' }
  },
  install: releaseInstaller({ requires: ['src.exe'] }),
  catalog: process.platform === 'win32' ? [
    entry('src', 'SRC 国内版', '崩坏：星穹铁道自动化，默认使用国内更新源', 'fullcn'),
    entry('src-global', 'SRC 国际版', '崩坏：星穹铁道自动化，默认使用国外更新源', 'full'),
  ] : [],
}
