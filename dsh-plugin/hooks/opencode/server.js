import { Plugin } from '@opencode/plugin'
import { report } from './report.mjs'

export default Plugin.define({
  id: 'ai-todo.task-board',
  async setup(ctx) {
    const option = ctx.options?.apiUrl
    const apiUrl = typeof option === 'string' && option.trim() ? option.trim() : process.env.TODOLIST_API_URL
    if (!apiUrl) return

    const prompt = await ctx.session.hook('prompt', async ({ sessionID, messageID }) => {
      try {
        const session = await ctx.session.get({ sessionID })
        if (session.parentID) return
        report(apiUrl, sessionID, 'UserPromptSubmit', {
          cwd: ctx.location.directory,
          title: session.title,
          turn_id: messageID,
        })
      } catch {
        console.error('task-board: unable to read OpenCode session')
      }
    })

    const idle = await ctx.session.hook('experimental.idle', async ({ sessionID }) => {
      let title
      try {
        const session = await ctx.session.get({ sessionID })
        if (session.parentID) return
        title = session.title
      } catch {
        console.error('task-board: unable to refresh OpenCode session title')
      }
      report(apiUrl, sessionID, 'Stop', { title })
    })

    const controller = new AbortController()
    void (async () => {
      const types = ['session.renamed', 'session.archived', 'session.deleted']
      for await (const event of ctx.event.subscribe({ types, signal: controller.signal })) {
        const { sessionID } = event.data
        if (event.type === 'session.renamed') {
          report(apiUrl, sessionID, 'TitleChanged', { title: event.data.title })
        } else {
          report(apiUrl, sessionID, 'SessionEnd')
        }
      }
    })().catch(() => {
      if (!controller.signal.aborted) console.error('task-board: OpenCode event stream failed')
    })

    return async () => {
      controller.abort()
      await Promise.all([prompt.dispose(), idle.dispose()])
    }
  },
})
