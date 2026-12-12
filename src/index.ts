import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { text, ui, type FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerNativeConfiguration } from './shared/game-plugins/native-config.ts'
import { src, srcNativeConfiguration, srcNativePreview, srcProfiles, srcRunConfiguration } from './lib/game-plugins/src.ts'
import { configureSrcRuntime, recoverSrcFiles } from './lib/game-plugins/src-runtime.ts'
import { updateSrcSettings } from './lib/game-plugins/src-settings.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

export default function createFeature({ dataDir }: FeatureRuntime) {
  configureSrcRuntime(dataDir)
  return adapterFeature(src, { apply(ctx) {
    void recoverSrcFiles()
    registerNativeConfiguration(ctx, dataDir, src.id, srcNativeConfiguration, updateSrcSettings)
    ctx.on('mas/before-targets', async (script, options) => {
      if (script.adapter !== src.id) return
      const { serial } = await srcRunConfiguration(script)
      options.signal.throwIfAborted()
      const inheritedAddress = (script.adapterConfig as Input | undefined)?.address
      if (src.usesAccountAdbTarget(script.accountConfig as Input ?? {}) && (script.emulatorId || (script.game as Input | undefined)?.kind === 'adb')
        && typeof inheritedAddress === 'string' && inheritedAddress.trim().toLowerCase() !== serial.toLowerCase()) {
        throw new Error('运行快照中的 ADB 地址与 SRC 原生档案不同，请更新宿主并检查设备关联')
      }
      if (!script.emulatorId) options.claimAdb?.(serial)
    })
    ctx.inject(['mas.ui', 'mas.scripts'], scope => {
      const scripts = scope.get('mas.scripts') as ScriptManager
      const configFor = (input: Input) => {
        const script = scripts.get(text(input, 'scriptId', '托管 ID'))
        if (!script || script.adapter !== src.id) throw new Error('未找到对应 SRC 托管')
        return script.adapterConfig as Input ?? {}
      }
      ui(scope).scope(scope, undefined, {
        'src.native.preview': input => srcNativePreview(configFor(input), input),
        'src.profiles': input => srcProfiles(configFor(input)),
      })
    })
  } })
}
