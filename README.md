# dsh-ashmake-prompt-refiner

A DeepSeek Harness (DSH) Web plugin that makes the agent **clarify first, write a precise prompt, then work** — and keeps the original dialogue retrievable.

> **Not published to npm.** Install it from GitHub (see [Install](#install)); typing only the bare package name `dsh-ashmake-prompt-refiner` will not work.

## What it does

By default a coding agent starts doing the work as soon as a user prompt arrives. This plugin inserts a clarification step between the user's request and the actual work:

1. **Clarify** — after every new human prompt, the plugin appends a hidden model-visible instruction: “If you have questions, ask me directly; if not, build it.” The agent uses DSH's native `ask_user_question` card for anything that materially affects scope, approach, acceptance criteria, or preferences.
2. **Write the final prompt** — before doing substantive work, the agent calls `finalize_prompt` with a precise, self-contained prompt. In Chat this call is rendered as an annotated **“Agent 优化后的提示词”** card.
3. **Work from the refined prompt** — on the next model step the plugin replaces the raw prompt and clarification exchange on the model surface with that refined prompt. Chat keeps showing the original user bubbles, questions, and tool cards; the working model request sees only the refined prompt.
4. **Read the original when needed** — the working agent can call `read_original_conversation` to retrieve the archived user prompt, clarification Q&A, and the written prompt. The original text is never lost.

### What the user sees

- The original user prompt stays in the transcript.
- Agent questions use the standard DSH question composer.
- `finalize_prompt` appears as a titled card with a status badge, the full refined prompt, a copy button, and a hint that the raw dialogue is archived.
- `read_original_conversation` appears as a compact, expandable row.
- No new Session event types are introduced.

### What the model sees

- Every new human prompt is followed by a hidden user-role instruction (`ashmake-prompt-refiner/instruction`).
- Each eligible agent receives a workflow section (`ashmake-prompt-refiner:policy`) in its system prompt.
- After `finalize_prompt`, the model surface contains the refined prompt (beginning with `【Agent 优化后的提示词｜已替代原始对话】`) instead of the raw prompt and clarification.
- The refined prompt's source is a normal `user/message` with a `replace` surface intent; append-origin transcript events stay in the log for Chat and for `read_original_conversation`.

## Install

This bundle is distributed through GitHub. You need a local DeepSeek Harness installation with the Web profile (`dsh web`).

### Plugin Manager / `plugin_manager`

Paste one of these into the install field:

```text
https://github.com/auto-ash/dsh-ashmake-prompt-refiner
```

```text
github:auto-ash/dsh-ashmake-prompt-refiner
```

### CLI

```sh
dsh plugin --profile web add github:auto-ash/dsh-ashmake-prompt-refiner
```

or with the HTTPS repository URL:

```sh
dsh plugin --profile web add https://github.com/auto-ash/dsh-ashmake-prompt-refiner
```

Remove it with:

```sh
dsh plugin --profile web remove dsh-ashmake-prompt-refiner
```

Restart `dsh web` after installing so the Host half is loaded; refresh the page so the two Client cards are picked up.

> The package is not on npm. `dsh plugin --profile web add dsh-ashmake-prompt-refiner` (without a GitHub source) is expected to fail.

## Usage

No command is required. After installation, send a prompt in a normal Web Session. The agent will:

- ask clarifying questions when needed;
- call `finalize_prompt` before substantive work;
- continue from the refined prompt;
- call `read_original_conversation` if it needs to verify the original wording or an earlier answer.

### Tools

| Tool | Purpose |
| --- | --- |
| `finalize_prompt({ prompt })` | Store the refined prompt; the next pre-step replaces the raw prompt + clarification on the model surface. Call once per new user request, after clarification and before work. Empty prompts and prompts over `maxPromptChars` are rejected. |
| `read_original_conversation({ round? })` | Read the archived raw prompt, clarification Q&A, and refined prompt. Defaults to the latest round; `round` is 1-based. Output is bounded by `maxConversationChars`. |

## Configuration

The bundle row has no Schemastery schema, so the Plugin Manager does not render a form for it. Override the row in the profile's `cordis.patch.yml` instead. `config` is replaced wholesale, not deep-merged:

```yaml
- id: ashmake-prompt-refiner
  name: dsh-ashmake-prompt-refiner
  config:
    instruction: |
      【需求澄清要求】
      有什么问题直接问我；没有的话，就把这个做出来。
      ...
    policySection: |
      ## AshMake Prompt Refiner：需求澄清与提示词优化
      ...
    excludePresets:
      - qq-chat
      - qq-chat-v2
    includePresets: []
    maxPromptChars: 20000
    maxConversationChars: 20000
```

| Key | Default | Meaning |
| --- | --- | --- |
| `instruction` | see [`lib/config.js`](lib/config.js) | Hidden instruction appended after every new human prompt. Must be a non-empty string. |
| `policySection` | see [`lib/config.js`](lib/config.js) | System-prompt workflow section. Set to an empty string to disable the section; tools and the instruction remain. |
| `excludePresets` | `["qq-chat", "qq-chat-v2"]` | Agent presets that do not receive the workflow. Defaults keep QQ bridge presets from being affected. |
| `includePresets` | `[]` | When non-empty, only these presets are eligible. Exclusion is applied first. |
| `maxPromptChars` | `20000` | Maximum length accepted by `finalize_prompt`. |
| `maxConversationChars` | `20000` | Maximum text returned by `read_original_conversation`; longer text is truncated with a note. |

Eligibility: the workflow is only attached to top-level Sessions. Sessions with `session.header.origin === 'subagent'` are always skipped; excluded presets and non-included presets are skipped as above.

## Verification

The repository ships 12 automated tests that exercise the real DSH `Session` surface semantics (not a hand-made mock surface). They cover replacement scope, append-origin transcript retention, multi-round behavior, iterative refinement, question/answer readback, preset/subagent exclusion, and the real `apply(ctx)` / `agent/pre-step` / tool / readback glue.

The tests need a local DeepSeek Harness installation for its `dsh-session` package. Set `DSH_SESSION_MODULE` to the installed `.../dsh-session/lib/index.js` file.

PowerShell:

```powershell
$env:DSH_SESSION_MODULE = "C:\path\to\dsh\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-session\lib\index.js"
node --test test/*.test.mjs
```

POSIX shell:

```sh
DSH_SESSION_MODULE=/path/to/dsh/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session/lib/index.js \
  node --test test/*.test.mjs
```

A real Agent loop run (headless DSH profile using this plugin) confirmed the full sequence: `finalize_prompt` → surface replacement → `read_original_conversation` returned the original prompt (including a token only present in the raw request) → the agent answered from that hidden context. The session log showed the appended instruction immediately after the user prompt and a `replace` event whose range covered exactly the original prompt and clarification.

## How it works

- **Host** (`index.js`, `lib/`): attaches per-agent tools and a prompt section, appends the hidden instruction in `agent/pre-step`, and applies the pending `finalize_prompt` on the next pre-step. `lib/core.js` contains the pure range/transcript logic.
- **Client** (`client.js`): registers two keyed `tool.call.toolview` cards; styles use DSH theme tokens only; visible text is localized in `zh`/`en`; no Harness Client package is imported.
- **Surface replacement vs Chat transcript**: Chat builds its human transcript from append-origin events, while the model request is derived from the Session surface. The replacement is a `user/message` with `surfaceOp: { op: "replace", ... }` and complete `sourceEventSeqs`; it shadows the original prompt, instruction, runtime context, clarification messages, and tool results from the model, while the append-origin events remain for Chat and `read_original_conversation`.

## Limitations

- **Not a hard gate.** The workflow relies on the system prompt, the appended instruction, and tool descriptions. If a model skips `finalize_prompt` and starts working, the plugin does not block it and the raw prompt is not replaced.
- **Replacement covers the whole clarification round.** From the first human prompt of the round (or the previous refined prompt for iterative re-finalization) through the `finalize_prompt` result, all surface nodes are hidden from the model. Work done before finalizing is therefore hidden from the model context too (it remains in the log and in `read_original_conversation`'s assistant text).
- **The archive is log-derived.** If a turn is cancelled right after `finalize_prompt` before the next pre-step, or compaction removed that round from the surface, there may be no archived round yet; the tool returns an explicit message.
- **Subagents are skipped.** They do not get the tools or the section; the parent should include needed background in a delegated prompt.
- **QQ bridge presets are excluded by default** (`qq-chat`, `qq-chat-v2`). Add other presets to `excludePresets` as needed.
- **Prompt/archive length limits** are 20,000 characters each by default; both are configurable.
- **Client cards require a page refresh** after installation when no client HMR watcher is running.

## Development

```text
index.js          Host plugin entry
lib/config.js     Configuration defaults/validation and eligibility
lib/core.js       Pure instruction/replacement/transcript logic
client.js         Client tool cards and locale dictionaries
locale/           Plugin Manager display metadata
cordis.patch.yml  Bundle row
test/             Node test suite (needs DSH_SESSION_MODULE)
```

Run the tests as shown in [Verification](#verification). There is no build step; the Host and Client files are plain ESM/JavaScript.

## License

MIT © 2026 auto-ash. See [LICENSE](LICENSE).
