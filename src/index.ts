import { adapterFeature } from '@auto-mas/plugin-sdk/server/adapters'
import { text, ui, type FeatureRuntime } from '@auto-mas/plugin-sdk/server/features'
import { registerNativeConfiguration } from '@auto-mas/plugin-sdk/server/native-config'
import { src, srcNativeConfiguration, srcNativePreview, srcProfiles, srcRunConfiguration } from './lib/game-plugins/src.ts'
import { updateSrcSettings } from './lib/game-plugins/src-settings.ts'
import type { ScriptManager } from '@auto-mas/plugin-sdk/server/script-manager'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

export default function createFeature({ dataDir }: FeatureRuntime) {
  return adapterFeature(src, { apply(ctx) {
    registerNativeConfiguration(ctx, dataDir, src.id, srcNativeConfiguration, updateSrcSettings)
    ctx.on('mas/before-targets', async (script, options) => {
      if (script.adapter !== src.id) return
      // Checks the planned device against the profile; the host claims the device itself for emulator targets.
      const { serial } = await srcRunConfiguration(script)
      options.signal.throwIfAborted()
      if (script.target?.kind !== 'emulator') options.claimAdb?.(serial)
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
