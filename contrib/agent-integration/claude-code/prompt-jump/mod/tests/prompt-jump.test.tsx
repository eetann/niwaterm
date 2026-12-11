// `claude plugin test contrib/agent-integration/claude-code/prompt-jump/mod`で流す。
//
// transcriptの行へのスクロール（`$.ui.scroll({ to: { requestId } })`）は、テストキットの
// `on("ui.scroll")`では代わりに答えられない（transcriptの行はengineの手前で解決されるため、
// 下に置いたhookまで届かず`no implementation for ui.scroll`で終わる）。そのためジャンプ先が
// 読めたときは、CLIの呼び方とスクロールまで進んだことだけを確かめる。

import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PLUGIN = 'niwaterm-prompt-jump'
const BAND = { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 80 }
const SURFACES = ['terminal', 'desktop'] as const

type Ran = { exitCode: number; stdout: string }

/** `niwa tab var get`の結果を差し替え、渡されたargvを記録する */
function stubCli(on: On, ran: Ran): string[][] {
  const argvs: string[][] = []
  on('process.run', (_$, e) => {
    argvs.push([...e.argv])

    return { value: { ...ran, stderr: '' } } as never
  })

  return argvs
}

/** トーストの文面を記録する */
function recordToasts(on: On): string[] {
  const toasts: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)

    return { value: undefined } as never
  })

  return toasts
}

describe('帯', () => {
  test('画面に出さないままジャンプ用のButtonを置く', async ($) => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ plugin: PLUGIN, surface, component: 'AbovePrompt', props: BAND as never })
      const box = await ui.find({ type: 'Box' })
      expect(box?.props.display).toBe('none')
      const button = await ui.find({ type: 'Button', key: 'niwaterm-jump' })
      expect(button?.props.action).toBe('app:openArtifact')
      await ui.unmount()
    }
  })

  test('アンケートが帯を使っている間は何も置かない', async ($) => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: PLUGIN,
        surface,
        component: 'AbovePrompt',
        props: { ...BAND, hasSurvey: true } as never,
      })
      expect(await ui.find({ type: 'Button', key: 'niwaterm-jump' })).toBeUndefined()
      await ui.unmount()
    }
  })
})

describe('押したとき', () => {
  test('ジャンプ先が空ならトーストで知らせ、スクロールしない', async ($, on) => {
    const argvs = stubCli(on, { exitCode: 0, stdout: '\n' })
    const toasts = recordToasts(on)
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND as never })
    await ui.press({ key: 'niwaterm-jump' })
    expect(argvs).toEqual([['niwa', 'tab', 'var', 'get', 'agent_jump']])
    expect(toasts).toEqual(['niwaterm: ジャンプ先が読めませんでした'])
  })

  test('CLIが失敗したらトーストで知らせ、スクロールしない', async ($, on) => {
    stubCli(on, { exitCode: 1, stdout: 'uuid-1\n' })
    const toasts = recordToasts(on)
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND as never })
    await ui.press({ key: 'niwaterm-jump' })
    expect(toasts).toEqual(['niwaterm: ジャンプ先が読めませんでした'])
  })

  test('ジャンプ先が読めたらtranscriptのスクロールへ進む', async ($, on) => {
    const argvs = stubCli(on, { exitCode: 0, stdout: 'uuid-1\n' })
    const toasts = recordToasts(on)
    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND as never })
    await expect(ui.press({ key: 'niwaterm-jump' })).rejects.toThrow(/ui\.scroll/)
    expect(argvs).toEqual([['niwa', 'tab', 'var', 'get', 'agent_jump']])
    expect(toasts).toEqual([])
  })
})
