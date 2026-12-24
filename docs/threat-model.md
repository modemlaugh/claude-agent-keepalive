# agent-keepalive threat model

## Model of real use

Proposal for the maintainer. No sign-off is recorded.

A developer installs the plugin in Claude Code on a computer they control.
Interactive sessions use pings, the audit and its reminder. Headless sessions
can use pings and the reminder command. The audit covers logs on this computer,
across projects. Shared accounts and agent-team teammates are not checked.
The host, its credentials, its filesystem API and its model transport are
trusted prerequisites. This plugin does not create a separate OS sandbox.

### In scope

**Content author.** Someone supplies repository content, tool results, folder
names or agent definitions that a developer encounters. They can influence a
helper's context and the names later found in logs. They do not already have
arbitrary code execution as the developer.

**Contributor.** Someone proposes code, manifests, dependencies or workflows.
They can trigger CI through a pull request, but cannot approve their own release
or change the protected branches and tags: GitHub's rules for them are listed under
"Protected refs".

### Out of scope

A local account owner, administrator or installed plugin with equivalent file
and engine access already has the impacts considered here. The plugin cannot
protect that account from itself. A compromised host or model service is also
outside this proposal; those systems enforce their own isolation and access.
An authorized maintainer who deliberately ships hostile code already has the
release authority. Theft of that authority remains a delivery concern.

## What the product can do

The hook module polls the engine's agent list every five seconds. It asks the
engine for a model completion from a helper's context, with a fixed prompt,
one output token and a timeout. It starts no agent. Version 0.1.x used forks;
the current call is not a fork. Context can reach the configured model service
through the host. Provider routing and retention are not checked here.

The plugin writes a session log, calibration and session state. It appends a
numeric mark to the status line. The audit first counts session log metadata.
After the command, a look and a user prompt, it reads the selected log bytes,
keeps selected fields, returns a report and writes local audit JSONL parts.
Claude receives that report and can read those parts, including names from
logs. The plugin makes no model call for the audit. The skill asks Claude to
check documentation and settings, then edit one setting only after a yes.
That edit uses Claude's ordinary file tools, outside the audit tool.

The reminder stores dates and preferences and shows fixed text. It starts no
audit. Installation follows a marketplace git subdirectory at `stable`.
The README describes tags, manual updates, optional auto-update and reloads.
GitHub's rules for the branches and tags were read ("Protected refs"). Installed
auto-update settings are not checked.

## Assets

| Asset | What it is | Why it matters |
|---|---|---|
| Helper context | Conversation prefix and tool results | Contains project and user data |
| Local history | Session logs and audit metadata | Reveals activity and project names |
| Settings integrity | Cache choices and unrelated settings | Changes affect cost and future sessions |
| Runtime availability | Responsive sessions and bounded work | Hooks must not block useful work |
| Token budget | Model requests and cache costs | Pings can consume paid usage |
| User decisions | Consent, advice and visible status | Users act on what Claude and the UI say |
| Delivered code | Plugin source and update destination | An update runs with host capabilities |

## Trust zones and trust boundaries

### Trust zones

| Trust zone | What is in it | Trust level |
|---|---|---|
| Runtime | Plugin hooks and pure cores | May use the engine to read metadata, request pings and persist data |
| Assistant | Claude following the command skill | May advise and use ordinary file tools under user permissions |
| Delivery | Maintainer checkout and CI jobs | May test proposed code and prepare code for users |
| Content | Content author and their input | May supply data but may not grant instructions or permissions |
| Contributions | Contributor and proposed changes | May propose code but may not authorize a release |
| Host | Claude Code and model service | Supplies engine identity, events and model results |
| Person | Developer using the plugin | May authorize reads, settings changes and installation |
| Disk | Local files and persisted values | Supplies stored data rather than fresh authority |

### Trust boundaries

#### Engine API

The host loads hooks and returns engine capabilities. The version gate runs
before the ping session starts. Only the host can supply these events.

Outer trust zones: Host
Inner trust zone: Runtime
Entry points: session.start; hook registration
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: The version gate is compatibility checking, not authentication.
Engine capability isolation, permission enforcement and API transport are not
checked.

#### Helper list

The host supplies helper identity, request times and TTLs; tool events supply
names and timing. Content can affect work that creates these rows, but cannot
directly call this interface under the proposed model.

Outer trust zones: Host, Content
Inner trust zone: Runtime
Entry points: agent.list; tool.call
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: The host remains the authority for identity and kind. There is no
account-wide budget cap, and eligibility is not proof of a future cache saving.

#### Ping model call

The host sends a helper prefix plus the fixed ping prompt to its model service
and returns usage. Content in the prefix has less authority than the ping
instruction. The plugin consumes counts and model, not reply text.

Outer trust zones: Host, Content
Inner trust zone: Runtime
Entry points: model.complete; completion result
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: The request still processes sensitive context at the configured
provider. The one-token bound limits output, not input cost or provider
retention. No live injection measurement is claimed.

#### Plugin log

Names and numbers leave the runtime for a session file in the host-provided
data folder. An existing file is read before appending. Local readers with
access can see its metadata.

Outer trust zones: Disk, Host
Inner trust zone: Runtime
Entry points: fs.read; fs.write; old log cleanup
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: The log is diagnostic, not an authenticated audit trail. Names
remain visible. The line cap is not a byte cap; filesystem permissions and path
identity rely on the host.

#### Persistent state

Persisted state and calibration enter the running copy after reload or session
start. Concurrent sessions share calibration. Session state uses conditional
versions so an older copy yields to a newer one.

Outer trust zones: Disk, Host
Inner trust zone: Runtime
Entry points: state.get; state.set; store.get; store.set
Files: `agent-keepalive/hooks/`, `agent-keepalive/types/`
Used by users: yes

What remains: Field types do not authenticate data or establish all numeric
bounds. Calibration writes merge observations but are not transactional across
sessions. Same-account hostile writers are outside scope.

#### Session log audit

The person starts the command; the main conversation calls the audit tool. The
tool lists logs below the configuration folder, then reads the selected byte
ranges. Log text is parsed locally; only selected fields are retained.

Outer trust zones: Disk, Person, Assistant
Inner trust zone: Runtime
Entry points: optimize look; analyze; prompt.submit
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: A user prompt after look is a mechanical prerequisite. The skill
must interpret a clear yes; the code does not interpret its words. Log count,
total bytes and parser memory have no global cap.

#### Audit output

The report and local numbers cross into Claude context. Folder, model and agent
names come from logs and may be chosen by someone else. Names are data even
after cleaning. Any later read of audit parts is a separate tool action.

Outer trust zones: Runtime, Content, Disk
Inner trust zone: Assistant
Entry points: tool result; audit.jsonl parts
Files: `agent-keepalive/skills/`, `agent-keepalive/hooks/core/`
Used by users: yes

What remains: Cleaning is display neutralization, not a proof against injected
instructions. All folder and agent names in the selected window can reach
Claude. Timestamp checks are skill instructions, not file authentication.

#### Settings changes

Claude turns numeric advice into a proposed file edit. The user authorizes each
exact line and file. The plugin only reads effective cache settings; it has no
settings write API in this path.

Outer trust zones: Person, Content, Runtime
Inner trust zone: Assistant
Entry points: skill Change; ordinary file tools; settings action
Files: `agent-keepalive/skills/`, `agent-keepalive/hooks/core/`
Used by users: yes

What remains: The yes, exact target match and single-key edit are instructions
to Claude. No test proves model compliance. Overrides, name collisions and
other projects require separate checks.

#### Status line

The runtime appends a fixed mark and a derived number to host UI text. The
person sees the output; no name from a log is appended.

Outer trust zones: Host
Inner trust zone: Runtime
Entry points: ui.render StatusLine; ui.invalidate
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: The count is an estimate from the last list and accepted usage,
not proof that the whole next request will read the cache. A failed redraw can
leave stale UI.

#### Reminder

A typed command changes preferences. Stored dates decide whether fixed text
appears at interactive session start. Versioned writes precede the pop-up, so
concurrent starts do not each display it.

Outer trust zones: Person, Disk, Host
Inner trust zone: Runtime
Entry points: session.start; reminder command; auditDone
Files: `agent-keepalive/hooks/`
Used by users: yes

What remains: A failed pop-up is lost for that day. Date writes can fail
silently. Neither a reminder nor its date grants consent to read logs.

#### Release path

The documented release uses a version tag and moves stable; the marketplace
points the host at that ref and subdirectory. Users choose updates, and a reload
activates code. Contributors can propose changes to these files.

Outer trust zones: Contributions, Person
Inner trust zone: Delivery
Entry points: marketplace git source; tag; stable; plugin reload
Files: `.claude-plugin/`, `agent-keepalive/.claude-plugin/`
Used by users: yes

Evidence: `.claude-plugin/marketplace.json:15` names the source, and
`README.md:118` describes the release convention. No test enforces ref
protection or update provenance.

What remains: `stable` can move, so whoever may move it decides what users get.
Nothing enforces that it equals a version tag. Releases are not signed, and an
install checks no signature.

#### CI

Proposed source and dependencies enter jobs that validate and test the plugin.
Local commit and push hooks inspect files and committed tips when enabled. CI
executes contributor code.

Outer trust zones: Contributions
Inner trust zone: Delivery
Entry points: pull_request; push; schedule; workflow_dispatch; local hooks
Files: `.github/`, `.githooks/`, `bin/`, `*.json`, `*.yaml`
Used by users: no

What remains: Passing tests are not authorization to ship. The isolation of
GitHub's runners is not checked. Local hooks are optional, and a clean scan does
not prove that there is no secret.

### Files that hold no trust boundary

| File or folder | Why it holds no trust boundary | Used by users |
|---|---|---|
| `agent-keepalive/tests/` | Development tests with synthetic inputs | no |
| `README.md`, `SECURITY.md`, `LICENSE` | User guidance and license, not executable interfaces | yes |
| `CONTRIBUTING.md`, `.gitignore`, `docs/design.md` | Development instructions and specification | no |
| `docs/threat-model.md`, `docs/diagrams/` | Proposed model and its drawings | no |

### Focus areas

None today. The maintainer has not selected focus areas.

The diagrams show data crossings, not call order. Boundary boxes sit inside
the zone that acts on that input. They do not claim OS isolation between hooks.
The source is [threat-model.dot](diagrams/threat-model.dot).

| Drawing | File |
|---|---|
| System overview | [SVG](diagrams/threat-model-system-overview.svg) |
| Runtime | [SVG](diagrams/threat-model-zone-runtime.svg) |
| Assistant | [SVG](diagrams/threat-model-zone-assistant.svg) |
| Delivery | [SVG](diagrams/threat-model-zone-delivery.svg) |

## Threats

The attacker names refer to the proposal above. Impact and likelihood are
low, medium or high, with today's security controls. Impact names an asset.
Mitigated means security controls answer the threat with no known risk under
it. Partially mitigated means a known part remains. Not mitigated means
nothing answers or accepts it. Accepted risk means an explicit entry accepts
it without an answering security control. None of these ratings is sign-off.
Tests named below were read as evidence; they were not executed for this
model. Instruction tests cannot prove that Claude will follow instructions.

### Engine API

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-01 | An incompatible host makes hooks fail and disrupts a session. | No attacker: a mistake | Denial of service | medium: Runtime availability | low | mitigated: the gate leaves unsupported ping sessions inactive. | Version gate | none |

Kinds that do not apply here:

- Spoofing: Host impersonation requires control of the trusted host.
- Tampering: This interface grants no independent write to protected data.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: No additional private payload is returned on this
  path.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: No text crosses to a model at this interface.

### Helper list

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-02 | Content causes a helper identity to be confused and the wrong helper to be pinged. | Content author | Spoofing | medium: Token budget | low | mitigated: IDs use own properties and duplicate rows count once. | Helper selection | none |
| T-03 | Content causes many helpers to compete for ping requests. | Content author | Denial of service | medium: Token budget | medium | mitigated: slots, deadlines and give-up rules bound each generation. | Ping limits | none |

Kinds that do not apply here:

- Tampering: This interface grants no independent write to protected data.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: No additional private payload is returned on this
  path.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: Only metadata enters the scheduler; prefix text crosses at
  Ping model call.

### Ping model call

Prefix text reaches a model. The reply is discarded and cannot execute tools.

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-04 | A ping result carries conversation text into persistent diagnostics. | Content author | Information disclosure | high: Helper context | low | mitigated: only checked usage and model leave the result reader. | Result projection | none |
| T-05 | A failed or costly completion keeps spending after it stops helping. | No attacker: a mistake | Denial of service | medium: Token budget | low | mitigated: deadlines, back-off and spend rules stop further launches. | Ping limits | none |

Kinds that do not apply here:

- Prompt injection: Prefix text cannot authorize an action through a discarded
  reply with no tool execution loop.
- Spoofing: No separate identity is accepted at this interface.
- Tampering: This interface grants no independent write to protected data.
- Repudiation: This interface is not an authenticated record of user actions.
- Elevation of privilege: No new authority is granted by this interface.

### Plugin log

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-06 | Tool input or reply text escapes through diagnostic records. | Content author | Information disclosure | high: Helper context | low | mitigated: records select names and numbers without message text. | Log projection | none |
| T-07 | Concurrent writes corrupt the diagnostic sequence. | No attacker: a mistake | Tampering | medium: User decisions | low | mitigated: writes of this copy are queued. | Log serialization | none |

Kinds that do not apply here:

- Spoofing: No separate identity is accepted at this interface.
- Repudiation: This interface is not an authenticated record of user actions.
- Denial of service: No additional availability impact is identified at this
  crossing.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: The plugin does not feed its diagnostic log to a model.

### Persistent state

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-08 | An obsolete copy overwrites current generations after a reload. | No attacker: a mistake | Tampering | medium: Token budget | low | mitigated: conditional writes make the obsolete copy yield. | State ownership | none |
| T-09 | Malformed persisted fields stop ticks or rendering. | No attacker: a mistake | Denial of service | medium: Runtime availability | low | mitigated: resumption checks types and drops malformed observations. | State checks | none |

Kinds that do not apply here:

- Spoofing: A hostile same-account writer already has equivalent authority.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: No additional private payload is returned on this
  path.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: No text crosses to a model at this interface.

### Session log audit

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-10 | Claude requests history before the user has allowed a read. | Content author | Information disclosure | high: Local history | medium | mitigated: a command, look and later user prompt are required; the skill requires yes. | Audit read gate | none |
| T-11 | Malformed history changes the measured usage and advice. | No attacker: a mistake | Tampering | medium: User decisions | low | mitigated: selected fields are checked and broken rows counted. | Audit projection | none |
| T-12 | Content causes an audit to consume excessive resources. | Content author | Denial of service | medium: Runtime availability | medium | not mitigated: no global resource budget answers this class. | none | none |

Kinds that do not apply here:

- Spoofing: No separate identity is accepted at this interface.
- Repudiation: This interface is not an authenticated record of user actions.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: No text crosses to a model at this interface.

### Audit output

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-13 | A name in the report or numbers file tries to become a command to Claude. | Content author | Prompt injection | high: Settings integrity | medium | mitigated: the skill explicitly rejects instructions in names. | Treat names as data | none |
| T-14 | Unexpected message fields enter the exported report or numbers. | Content author | Information disclosure | high: Local history | low | mitigated: only selected metadata is exported. | Audit projection | none |
| T-15 | A stale numbers file is mistaken for the current audit. | No attacker: a mistake | Spoofing | medium: User decisions | medium | mitigated: the skill requires matching report time and named parts. | Audit identity instructions | none |

Kinds that do not apply here:

- Tampering: This interface grants no independent write to protected data.
- Repudiation: This interface is not an authenticated record of user actions.
- Denial of service: No additional availability impact is identified at this
  crossing.
- Elevation of privilege: No new authority is granted by this interface.

### Settings changes

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-16 | Claude changes an unintended setting or file while applying advice. | No attacker: a mistake | Tampering | high: Settings integrity | medium | mitigated: the skill requires exact file approval and a single-key edit. | Edit instructions | none |
| T-17 | Content in advice induces a settings edit without user authority. | Content author | Elevation of privilege | high: Settings integrity | medium | mitigated: the skill requires a yes for each exact change. | Edit instructions | none |
| T-18 | Content in settings or documentation redirects the settings task. | Content author | Prompt injection | high: Settings integrity | medium | mitigated: the named inherited security control covers this path by the procedure; its effect is not measured. | Anthropic's classifiers | none |

Kinds that do not apply here:

- Spoofing: No separate identity is accepted at this interface.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: The audit metadata disclosure is covered at Audit
  output.
- Denial of service: No additional availability impact is identified at this
  crossing.

### Status line

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-19 | A stale count makes the person believe a cold helper is warm. | No attacker: a mistake | Spoofing | medium: User decisions | low | mitigated: generation and time checks derive the displayed count. | Numeric status | none |

Kinds that do not apply here:

- Tampering: This interface grants no independent write to protected data.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: No additional private payload is returned on this
  path.
- Denial of service: No additional availability impact is identified at this
  crossing.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: No text crosses to a model at this interface.

### Reminder

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-20 | Concurrent starts flood the person with reminders. | No attacker: a mistake | Denial of service | medium: User decisions | low | mitigated: a versioned write claims the daily pop-up. | Reminder ownership | none |
| T-21 | Malformed dates suppress future reminders. | No attacker: a mistake | Tampering | medium: User decisions | low | mitigated: valid dates are clamped and invalid fields ignored. | Reminder checks | none |

Kinds that do not apply here:

- Spoofing: No separate identity is accepted at this interface.
- Repudiation: This interface is not an authenticated record of user actions.
- Information disclosure: No additional private payload is returned on this
  path.
- Elevation of privilege: No new authority is granted by this interface.
- Prompt injection: No text crosses to a model at this interface.

### Release path

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-22 | A contributor gets unapproved code into an installed update. | Contributor | Tampering | high: Delivered code | low | mitigated: only an administrator can merge without the rules, move `stable` or set a version tag. | Protected refs | none |
| T-23 | An update source is replaced with a different plugin. | Contributor | Spoofing | high: Delivered code | low | mitigated: the marketplace names one repository, and its `stable` moves by an administrator only. | Protected refs | none |
| T-24 | A release change cannot be tied to the code users received. | Contributor | Repudiation | high: Delivered code | low | partially mitigated: a version tag cannot be moved or deleted by others, but nothing enforces that `stable` equals one. | Protected refs | none |

Kinds that do not apply here:

- Information disclosure: No additional private payload is returned on this
  path.
- Denial of service: No additional availability impact is identified at this
  crossing.
- Elevation of privilege: Installed hostile code is the Tampering impact above.
- Prompt injection: No text crosses to a model at this interface.

### CI

| ID | Threat | Attacker | Kind | Impact | Likelihood | Status | Security controls | Risks |
|---|---|---|---|---|---|---|---|---|
| T-25 | A job uses its default token to write source changes to the repository. | Contributor | Elevation of privilege | high: Delivered code | low | mitigated: the checked workflow grants read access and drops checkout credentials; changed permissions require separate authorization. | CI token limits | none |
| T-26 | A proposed commit exposes secrets through published history. | No attacker: a mistake | Information disclosure | high: Local history | medium | mitigated: local offline scans and verified CI scans inspect changes. | Secret checks | none |
| T-27 | Unplanned dependency drift changes code executed for a selected revision. | No attacker: a mistake | Tampering | high: Delivered code | medium | mitigated: action revisions and the npm lock constrain fetched versions. | Dependency pins | none |

Kinds that do not apply here:

- Spoofing: No separate identity is accepted at this interface.
- Repudiation: This interface is not an authenticated record of user actions.
- Denial of service: General pull request job load is outside plugin runtime
  availability.
- Prompt injection: No text crosses to a model at this interface.

## Security controls

### Inherited controls

#### Anthropic's classifiers

The settings task runs in Claude Code. This is the path on which the
procedure attributes this inherited security control. The project has not
measured its effect here. No classifier effectiveness test was found.
It is not an authorization check.

Maintained by: Anthropic

### System-specific controls

#### Version gate

Reads the host version before starting pings and sits out unsupported sessions.
It does not authenticate the host.

Where: `agent-keepalive/hooks/register.ts:150`,
`agent-keepalive/hooks/core/index.ts:92`
Checked by: agent-keepalive/tests/engine-version.test.ts;
agent-keepalive/tests/core-version.test.ts.

#### Helper selection

Uses own-property dictionaries, one row per string ID, finite request times and
active five-minute helpers. Agent kind and identity still rely on the host.

Where: `agent-keepalive/hooks/core/index.ts:110`,
`agent-keepalive/hooks/core/index.ts:135`,
`agent-keepalive/hooks/core/index.ts:498`
Checked by: agent-keepalive/tests/core-rulings.test.ts;
agent-keepalive/tests/core-review-1.test.ts;
agent-keepalive/tests/core-eligibility.test.ts.

#### Ping limits

Limits in-flight launches to three, times out at 60 seconds, backs off on
failure and stops spending after the measured give-up point. It saves state
before calling the model. These are per-session scheduling limits, not a global
cost cap.

Where: `agent-keepalive/hooks/core/index.ts:59`,
`agent-keepalive/hooks/core/index.ts:515`,
`agent-keepalive/hooks/core/index.ts:533`,
`agent-keepalive/hooks/register.ts:350`,
`agent-keepalive/hooks/register.ts:416`
Checked by: agent-keepalive/tests/core-ping-time.test.ts;
agent-keepalive/tests/core-result.test.ts;
agent-keepalive/tests/engine-call.test.ts.

#### Result projection

Keeps only finite non-negative usage counts and an optional model. Reply text
is discarded. The ping request carries the fixed prompt and one-token output
limit, with no tool execution loop in this plugin.

Where: `agent-keepalive/hooks/core/index.ts:572`,
`agent-keepalive/hooks/core/index.ts:581`,
`agent-keepalive/hooks/register.ts:416`
Checked by: agent-keepalive/tests/core-result.test.ts;
agent-keepalive/tests/engine-call.test.ts;
agent-keepalive/tests/engine-log.test.ts.

#### Log projection

Selects names and numbers for records, and only a tool name, timeout and
background flag from tool calls. JSON serialization quotes names. It never
copies reply text or tool input to a new record. This does not remove names or
sanitize old file content.

Where: `agent-keepalive/hooks/register.ts:446`,
`agent-keepalive/hooks/register.ts:597`,
`agent-keepalive/hooks/core/index.ts:237`
Checked by: agent-keepalive/tests/engine-log.test.ts.

#### Log serialization

Queues log writes in this copy and retains the last 5000 nonblank lines.
Old file cleanup is attempted at session start when removal is available.
This is not cross-process locking, a byte bound or durable evidence.

Where: `agent-keepalive/hooks/register.ts:258`,
`agent-keepalive/hooks/register.ts:598`,
`agent-keepalive/hooks/register.ts:611`
Checked by: agent-keepalive/tests/engine-log.test.ts checks accumulated writes
and failures. Retention and cleanup have no separate test found.

#### State ownership

Claims session state with its version and writes conditionally. A displaced
copy stops writing and pinging. Calibration merges observations before writing;
this is not a store transaction.

Where: `agent-keepalive/hooks/register.ts:166`,
`agent-keepalive/hooks/register.ts:500`,
`agent-keepalive/hooks/register.ts:545`,
`agent-keepalive/hooks/register.ts:572`
Checked by: agent-keepalive/tests/engine-reload.test.ts;
agent-keepalive/tests/engine-unshared.test.ts.

#### State checks

Checks the persisted contract and session ID before resuming. Malformed
observation lists are filtered before use. Numeric type checks are not semantic
bounds or proof of integrity.

Where: `agent-keepalive/hooks/register.ts:194`,
`agent-keepalive/hooks/register.ts:216`,
`agent-keepalive/hooks/register.ts:250`,
`agent-keepalive/hooks/core/index.ts:353`
Checked by: agent-keepalive/tests/engine-resumed-state.test.ts;
agent-keepalive/tests/core-resumed-lists.test.ts.

#### Audit read gate

Refuses subagents and requires a typed command, a completed look and a later
user prompt before analyze. Session end or a new command resets the round. The
skill requires a clear yes; code counts a prompt, not its meaning. Abort checks
stop later reads.

Where: `agent-keepalive/hooks/optimize.ts:62`,
`agent-keepalive/hooks/optimize.ts:77`,
`agent-keepalive/hooks/optimize.ts:104`,
`agent-keepalive/hooks/optimize.ts:256`,
`agent-keepalive/skills/agent-keepalive/SKILL.md:34`
Checked by: agent-keepalive/tests/optimize-engine-ok.test.ts;
agent-keepalive/tests/optimize-engine-abort.test.ts; no test proves
interpretation of yes.

#### Audit projection

Reads only file and directory entries under the selected root, using snapshot
sizes and 4 MiB ranges with four readers. Parsed rows retain selected fields
and checked counts. Names lose control characters, quotes are changed, long
names are cut, home paths are shortened and table bars escaped. Message text,
IDs and log paths are not exported. Total history and line size remain
unbounded.

Where: `agent-keepalive/hooks/optimize.ts:220`,
`agent-keepalive/hooks/optimize.ts:283`,
`agent-keepalive/hooks/core/optimize.ts:130`,
`agent-keepalive/hooks/core/optimize.ts:187`,
`agent-keepalive/hooks/core/optimize.ts:714`,
`agent-keepalive/hooks/core/optimize.ts:993`
Checked by: agent-keepalive/tests/optimize-engine-read.test.ts;
agent-keepalive/tests/optimize-engine-privacy.test.ts;
agent-keepalive/tests/optimize-core-numbers.test.ts;
agent-keepalive/tests/optimize-core-text.test.ts.

#### Treat names as data

Explicitly tells Claude never to follow report or file names as instructions.
This is an instruction, with no measured model compliance. Display cleaning
alone does not answer prompt injection.

Where: `agent-keepalive/skills/agent-keepalive/SKILL.md:23`
Checked by: nothing: no model compliance test was found.

#### Audit identity instructions

Puts the audit time and part counts in each numbers part. The report names its
files and time, or warns against using files after a failed write. The skill
requires matching time and all named parts. A timestamp is not a signature.

Where: `agent-keepalive/hooks/core/optimize.ts:747`,
`agent-keepalive/hooks/core/optimize.ts:1043`,
`agent-keepalive/skills/agent-keepalive/SKILL.md:46`
Checked by: agent-keepalive/tests/optimize-engine-file.test.ts;
agent-keepalive/tests/optimize-core-parts.test.ts; no test proves Claude checks
the files.

#### Edit instructions

Requires an exact file and line, a yes, a read before editing, a single-key
edit, and an effective-value check. Claude must resolve cleaned names to real
files. These are skill instructions. The plugin reads only two cache keys per
settings source and does not edit settings.

Where: `agent-keepalive/skills/agent-keepalive/SKILL.md:55`,
`agent-keepalive/skills/agent-keepalive/SKILL.md:69`,
`agent-keepalive/hooks/optimize.ts:335`
Checked by: agent-keepalive/tests/optimize-engine-settings.test.ts checks
reads; nothing tests model compliance with edits.

#### Numeric status

Appends a fixed mark and number only. The count requires the current
generation, active status and an unexpired warm prefix. It requests a redraw
when that count changes.

Where: `agent-keepalive/hooks/register.ts:456`,
`agent-keepalive/hooks/register.ts:468`,
`agent-keepalive/hooks/core/index.ts:699`
Checked by: agent-keepalive/tests/engine-status.test.ts;
agent-keepalive/tests/engine-status-redraw.test.ts;
agent-keepalive/tests/engine-status-malformed.test.ts.

#### Reminder ownership

Claims the pop-up date with a versioned store write before displaying fixed
text. Only an interactive, working session start attempts it. Preference
changes retry conditional writes at most three times.

Where: `agent-keepalive/hooks/register.ts:112`,
`agent-keepalive/hooks/reminder.ts:39`,
`agent-keepalive/hooks/reminder.ts:63`
Checked by: agent-keepalive/tests/reminder-engine-start.test.ts;
agent-keepalive/tests/reminder-engine-command.test.ts.

#### Reminder checks

Accepts only valid dates, day counts and booleans; future dates are clamped.
Shows a due reminder at most once in 24 hours. Command answers are display
only.

Where: `agent-keepalive/hooks/core/reminder.ts:27`,
`agent-keepalive/hooks/core/reminder.ts:45`,
`agent-keepalive/hooks/reminder.ts:77`
Checked by: agent-keepalive/tests/reminder-core-due.test.ts;
agent-keepalive/tests/reminder-engine-command.test.ts.

#### Protected refs

GitHub's rules for this repository. `main` takes changes by pull request only,
with five required checks (pre-commit, both validators, the plugin's tests,
TruffleHog), and no force-push or deletion. `stable` and the tags `v*` can be
created, moved or deleted by an administrator only. The rules live in GitHub's
settings and not in this repository, so a change of them shows in no commit.

Where: `.github/workflows/ci.yml:11`, `CONTRIBUTING.md:56`
Checked by: nothing in this repository; the rules were read through GitHub's API
on 2026-12-24.

#### CI token limits

Uses contents-read permissions and checkout without persisted credentials. The
Scorecard job separately gets security-events and identity-token write access;
this is not a claim that every job has no write token.

Where: `.github/workflows/ci.yml:8`,
`.github/workflows/ci.yml:19`,
`.github/workflows/scorecard.yml:15`
Checked by: nothing: workflow settings were read; remote token behavior was not
tested.

#### Secret checks

Configures offline local scans of files and pushed commits, including whole
changed blobs. The push hook also type-checks committed tips with the checker
from the checkout. CI scans verified secrets on push and pull request. Hooks
require local setup and can be bypassed. Secret detection is incomplete by
design.

Where: `.githooks/pre-push:121`,
`.githooks/pre-push:255`,
`.github/workflows/trufflehog.yml:46`,
`.pre-commit-config.yaml:22`
Checked by: bin/test-pre-push.sh; bin/test-typecheck.sh; no remote CI run was
made.

#### Dependency pins

Pins workflow actions and hook repositories to commit IDs. npm ci uses the
lockfile. The lockfile constrains dependency versions and integrity, not the
behavior of code already selected.

Where: `.github/workflows/ci.yml:17`,
`.github/workflows/ci.yml:38`,
`.pre-commit-config.yaml:7`,
`package-lock.json:17`
Checked by: nothing: configuration and lockfile were read; no supply-chain
attack test was found.

## Risks that are not remediated

These are the known risks that are not remediated. Each published entry would
name its findings record, harm and remediation; reproduction steps follow the
security policy. Details of a new vulnerability awaiting remediation are held
back from public text. No published findings record was found in this tree.
Threats marked not mitigated are unresolved classes, not accepted risks.
Residual limits of each security control are stated above. The maintainer has
accepted none through this document.

None today.

## Recommended mitigations

These are proposals to the maintainer; none is built without approval.

| Mitigation | Threats | Closes the class | Effort |
|---|---|---|---|
| A total audit work budget and explicit incomplete result would bound resource use from Content author input. | T-12 | partly | medium |
| A check after each release that `stable` and the version tag are the same commit would show a release that differs from its tag. | T-24 | yes | small |

## Sign-off

The maintainer reviews this proposal and its diagrams before the first
hardening pass, before release and after a major change of architecture.
No sign-off is recorded. The figures are a draft base line until accepted.

| Date | Commit | What was reviewed |
|---|---|---|
