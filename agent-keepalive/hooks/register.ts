// agent-keepalive: keeps a waiting helper agent's five-minute prompt cache
// warm. docs/design.md is the specification. the core (./core) decides; this
// module makes every engine call. the wiring is not built yet: it registers
// no hooks.
import type { Register } from 'claude-code'

export const register: Register = () => {}
