import type { LogObserver, AdapterTaskEvent, RunResult } from '@auto-mas/plugin-sdk/server/run-lifecycle'

const stamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\.\d{1,6} /u
const startTask = /Scheduler:\s*Start task\s+`?([A-Za-z][A-Za-z0-9_]*)`?/iu
const endTask = /Scheduler:\s*End task\s+`?([A-Za-z][A-Za-z0-9_]*)`?/iu
const waiting = /\bClose game during wait\s*$/iu
const takeover = /Request human takeover/iu
const unsupportedPage = /Please switch to a supported page before starting SRC/iu

/** Names of SRC's scheduler tasks. Unknown names fall back to the raw name. */
const taskLabels: Record<string, string> = {
  Restart: '重启游戏', Dungeon: '每日副本', Ornament: '饰品提取', Weekly: '历战余响', Rogue: '模拟宇宙',
  DailyQuest: '每日实训', Assignment: '委托', Freebies: '免费福利', BattlePass: '无名勋礼', DataUpdate: '数据更新',
  Resource: '资源', Daily: '每日', Reward: '奖励', DailyTraining: '每日实训', Planner: '养成规划', Item: '物品',
  DungeonDaily: '每日副本',
}

export const srcTaskLabel = (name: string) => taskLabels[name] ?? name

function localIso(date: string, time: string) {
  const value = new Date(`${date}T${time}`)
  return Number.isNaN(value.getTime()) ? undefined : value.toISOString()
}

function structured(line: string) {
  const match = stamp.exec(line)
  return match ? { at: localIso(match[1], match[2]), text: line.slice(match[0].length) } : undefined
}

/** Pure line parser for the host timeline. Only SRC's timestamped log lines count. */
export function parseSrcTaskLog(line: string): AdapterTaskEvent | undefined {
  const entry = structured(line)
  if (!entry) return undefined
  const { at, text } = entry
  let match = startTask.exec(text)
  if (match) return { id: `task:${match[1]}`, label: srcTaskLabel(match[1]), status: 'started', at }
  match = endTask.exec(text)
  if (match) return { id: `task:${match[1]}`, label: srcTaskLabel(match[1]), status: 'completed', at }
  if (waiting.test(text)) return { id: 'queue-wait', label: '任务队列进入等待', status: 'completed', at }
  if (takeover.test(text)) return { id: 'takeover', label: 'SRC 需要用户接管', status: 'failed', at, message: '请在游戏中手动处理后重试' }
  if (unsupportedPage.test(text)) return { id: 'unsupported-page', label: '游戏停留在不支持的页面', status: 'failed', at }
  return undefined
}

type TaskStat = { name: string; state: '进行中' | '完成'; runs: number }

/** Accumulates the task list of one run so the history has more than a pass/fail flag. */
export function observeSrcLog(): LogObserver {
  const tasks = new Map<string, TaskStat>()
  let queueWaiting = false
  let failure: string | undefined
  const fail = (text: string) => { failure ??= text }
  return {
    line(raw) {
      const entry = structured(raw)
      if (!entry) return
      const { text } = entry
      let match = startTask.exec(text)
      if (match) {
        const stat = tasks.get(match[1]) ?? { name: match[1], state: '进行中' as const, runs: 0 }
        stat.state = '进行中'
        stat.runs += 1
        tasks.set(match[1], stat)
        return
      }
      match = endTask.exec(text)
      if (match) {
        const stat = tasks.get(match[1])
        if (stat) stat.state = '完成'
        return
      }
      if (waiting.test(text)) queueWaiting = true
      else if (takeover.test(text)) fail('SRC 需要用户接管')
      else if (unsupportedPage.test(text)) fail('SRC 启动时游戏停留在不支持的页面')
      else if (/\bCRITICAL\b/u.test(text)) fail(text.slice(0, 200))
    },
    finish(outcome) {
      if (outcome === 'cancelled' && !tasks.size) return undefined
      const done = [...tasks.values()].filter(task => task.state === '完成').length
      const result: RunResult = {
        outcome: outcome === 'success' && queueWaiting && !failure ? 'completed' : outcome === 'success' ? 'incomplete' : 'failed',
        summary: failure ?? (tasks.size
          ? `SRC 本轮执行 ${tasks.size} 个任务，完成 ${done} 个${queueWaiting ? '，队列已进入等待' : ''}`
          : queueWaiting ? 'SRC 本轮无到期任务' : undefined),
        fields: { 任务数: tasks.size, 已完成任务: done, 队列等待: queueWaiting },
      }
      if (tasks.size) {
        result.sections = [{ title: 'SRC 任务', rows: [...tasks.values()].slice(0, 100).map(task => ({
          label: srcTaskLabel(task.name), value: task.runs > 1 ? `${task.state}（${task.runs} 次）` : task.state,
        })) }]
      }
      return result
    },
  }
}
