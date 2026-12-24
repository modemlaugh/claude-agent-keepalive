// the probe of bin/live-check.sh: as each model request of the session ends, one line in the
// file $LIVE_CHECK_OUT, with whose request it was, when it was sent and ended, and its token
// counts. it reads no text.
import type { Register } from 'claude-code'

export const register: Register = on => {
  const lines: string[] = []
  on('turn.step', async function* ($, e, next) {
    const start = await $.clock.now()
    const result = yield* next(e)
    const u = result.usage
    lines.push(JSON.stringify({
      // null for the main conversation.
      helper: e.agentId ?? null,
      start,
      end: await $.clock.now(),
      usage: u && {
        read: u.cache_read_input_tokens,
        write: u.cache_creation_input_tokens,
        input: u.input_tokens,
        output: u.output_tokens,
        write1h: u.ephemeral_1h_input_tokens ?? 0,
      },
    }))
    const out = await $.env.get('LIVE_CHECK_OUT')
    if (out !== undefined) await $.fs.write(out, `${lines.join('\n')}\n`)
    return result
  })
}
