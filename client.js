/**
 * Client half of the AshMake Prompt Refiner bundle (`dsh-ashmake-prompt-refiner`).
 *
 * Registers two keyed `tool.call.toolview` entries:
 *  - `finalize_prompt`: the annotated "Agent 优化后的提示词" card;
 *  - `read_original_conversation`: a compact, expandable readback row.
 *
 * No Harness Client package is imported as a module; only React comes from the
 * browser module table. Styling uses the host's `--dsw-*` theme tokens and a
 * plugin-prefixed stylesheet rendered with each card.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ashmake-prompt-refiner',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState } = React;

    const NS = 'ashmakePromptRefiner';
    const zh = {
      'finalize.title': 'Agent 优化后的提示词',
      'finalize.preparing': '正在整理优化后的提示词',
      'finalize.running': '正在整理优化后的提示词',
      'finalize.done': '已用于本轮工作',
      'finalize.error': '未能生效',
      'finalize.empty': '（没有可显示的提示词）',
      'finalize.copy': '复制',
      'finalize.copied': '已复制',
      'finalize.hint': '原始提示词与澄清对话已归档；工作 Agent 可调用 read_original_conversation 核对原文。',
      'finalize.errorLabel': '失败原因',
      'read.title': '读取原始对话',
      'read.running': '正在读取归档对话',
      'read.done': '已读取归档对话',
      'read.error': '读取失败',
      'read.hint': '原始用户提示词 / 澄清问答（仅工作 Agent 可见）',
      'read.expand': '展开',
      'read.collapse': '收起',
      'read.empty': '（没有可显示的归档内容）',
    };
    const en = {
      'finalize.title': 'Agent-refined prompt',
      'finalize.preparing': 'Writing the refined prompt',
      'finalize.running': 'Writing the refined prompt',
      'finalize.done': 'In use for this round',
      'finalize.error': 'Not activated',
      'finalize.empty': '(No prompt to display)',
      'finalize.copy': 'Copy',
      'finalize.copied': 'Copied',
      'finalize.hint': 'The raw prompt and clarification are archived; the working agent can call read_original_conversation to inspect them.',
      'finalize.errorLabel': 'Failure',
      'read.title': 'Read original conversation',
      'read.running': 'Reading the archived conversation',
      'read.done': 'Archived conversation read',
      'read.error': 'Read failed',
      'read.hint': 'Raw user prompt / clarification Q&A (for the working agent)',
      'read.expand': 'Expand',
      'read.collapse': 'Collapse',
      'read.empty': '(No archived content to display)',
    };

    const CSS = `
.dsh-pr-card{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.28));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,transparent);margin:4px 0;overflow:hidden;min-width:0}
.dsh-pr-card[data-state="error"]{border-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-border-l2,currentColor))}
.dsh-pr-head{display:flex;align-items:center;gap:8px;min-width:0;padding:9px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,inherit)}
.dsh-pr-icon{display:inline-flex;flex:none;align-items:center;justify-content:center;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,currentColor))}
.dsh-pr-card[data-state="error"] .dsh-pr-icon{color:var(--dsw-alias-state-error-primary,currentColor)}
.dsh-pr-title{font-weight:600;color:var(--dsw-alias-label-primary,inherit);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsh-pr-sub{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dsh-pr-badge{margin-left:auto;flex:none;border:1px solid var(--dsw-alias-border-l2,currentColor);border-radius:999px;padding:1px 8px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.dsh-pr-badge[data-state="running"],.dsh-pr-badge[data-state="preparing"]{color:var(--dsw-alias-state-business-primary,inherit);border-color:var(--dsw-alias-state-business-primary,currentColor)}
.dsh-pr-badge[data-state="done"]{color:var(--dsw-alias-state-success-primary,inherit);border-color:var(--dsw-alias-state-success-primary,currentColor)}
.dsh-pr-badge[data-state="error"]{color:var(--dsw-alias-state-error-primary,inherit);border-color:var(--dsw-alias-state-error-primary,currentColor)}
.dsh-pr-body{padding:0 12px 10px 12px;min-width:0}
.dsh-pr-prompt{box-sizing:border-box;margin:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.22));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-base,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:var(--dsh-content-font-size,14px);line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;max-height:340px;overflow:auto}
.dsh-pr-result{box-sizing:border-box;margin:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.22));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-base,transparent);color:var(--dsw-alias-label-secondary,inherit);font:var(--dsw-font-markdown-code-block-small,12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace);white-space:pre-wrap;overflow-wrap:anywhere;max-height:300px;overflow:auto}
.dsh-pr-error{margin:0 0 8px;color:var(--dsw-alias-state-error-primary,inherit);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dsh-pr-foot{display:flex;align-items:center;gap:8px;padding:7px 12px 9px;border-top:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.22));font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.dsh-pr-hint{min-width:0;flex:1;overflow-wrap:anywhere}
.dsh-pr-btn{flex:none;border:1px solid var(--dsw-alias-border-l2,currentColor);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer;font:inherit;font-size:11px;line-height:16px;padding:1px 8px;white-space:nowrap}
.dsh-pr-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary,inherit)}
.dsh-pr-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,currentColor));outline-offset:1px}
.dsh-pr-row{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:9px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;min-width:0}
.dsh-pr-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08))}
.dsh-pr-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,currentColor));outline-offset:-2px}
.dsh-pr-chevron{display:inline-flex;flex:none;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));transition:transform .12s ease}
.dsh-pr-chevron[data-open="true"]{transform:rotate(90deg)}
.dsh-pr-rowBody{padding:0 12px 10px 36px;min-width:0}
@media (prefers-reduced-motion:reduce){.dsh-pr-chevron{transition:none}}
`;

    const SPARKLE = h('svg', {
      width: 14,
      height: 14,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': true,
    }, h('path', {
      d: 'M8 1.5 9.35 5.4 13.25 6.75 9.35 8.1 8 12 6.65 8.1 2.75 6.75 6.65 5.4 8 1.5Z',
      stroke: 'currentColor',
      strokeWidth: 1.25,
      strokeLinejoin: 'round',
    }), h('path', {
      d: 'M13 11.2 13.5 12.5 14.8 13 13.5 13.5 13 14.8 12.5 13.5 11.2 13 12.5 12.5 13 11.2Z',
      fill: 'currentColor',
    }));

    const BOOK = h('svg', {
      width: 14,
      height: 14,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': true,
    }, h('path', {
      d: 'M2.5 3.25c1.6-.45 3.3-.35 4.75.45v9.05c-1.45-.8-3.15-.9-4.75-.45V3.25ZM13.5 3.25c-1.6-.45-3.3-.35-4.75.45v9.05c1.45-.8 3.15-.9 4.75-.45V3.25Z',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }));

    const CHEVRON = h('svg', {
      width: 12,
      height: 12,
      viewBox: '0 0 12 12',
      fill: 'none',
      'aria-hidden': true,
    }, h('path', {
      d: 'M4.25 2.5 7.75 6l-3.5 3.5',
      stroke: 'currentColor',
      strokeWidth: 1.35,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }));

    function parseArgs(raw) {
      if (typeof raw !== 'string' || raw.trim() === '') return undefined;
      try {
        return JSON.parse(raw);
      } catch {
        return undefined;
      }
    }

    function textOfContent(content) {
      if (!Array.isArray(content)) return '';
      return content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n');
    }

    function errorText(block, t) {
      if (!block) return '';
      const fromContent = textOfContent(block.content).trim();
      const reason = typeof block.error?.reason === 'string' ? block.error.reason.trim() : '';
      const code = typeof block.error?.code === 'string' ? block.error.code : '';
      const text = reason || fromContent || code;
      return text === '' ? t('finalize.error') : text;
    }

    function Styles() {
      return h('style', { 'data-plugin': 'dsh-ashmake-prompt-refiner' }, CSS);
    }

    function CopyButton({ text, t }) {
      const [copied, setCopied] = useState(false);
      const onCopy = () => {
        try {
          const result = navigator.clipboard?.writeText?.(text);
          Promise.resolve(result).then(() => {
            setCopied(true);
          }, () => {});
        } catch {
          // Clipboard access is best-effort; the prompt remains selectable.
        }
      };
      return h('button', {
        type: 'button',
        className: 'dsh-pr-btn',
        onClick: onCopy,
        'aria-label': t('finalize.copy'),
      }, copied ? t('finalize.copied') : t('finalize.copy'));
    }

    /**
     * Annotated card for the agent-written prompt.
     */
    function FinalizePromptRow(props) {
      const { t, phase, block } = props;
      const raw = phase === 'preparing' ? '' : phase === 'start' ? (block?.argsRaw ?? '') : (block?.call?.argsRaw ?? '');
      const args = parseArgs(raw);
      const prompt = typeof args?.prompt === 'string' ? args.prompt.trim() : '';
      const state = phase === 'preparing' ? 'preparing' : phase === 'start' ? 'running' : block?.isError ? 'error' : 'done';
      const badgeKey = state === 'preparing' ? 'finalize.preparing' : state === 'running' ? 'finalize.running' : state === 'error' ? 'finalize.error' : 'finalize.done';
      const failure = state === 'error' ? errorText(block, t) : '';

      return h(React.Fragment, null,
        h(Styles),
        h('div', {
          className: 'dsh-pr-card',
          'data-tool': 'finalize_prompt',
          'data-state': state,
          role: 'group',
          'aria-label': t('finalize.title'),
        },
        h('div', { className: 'dsh-pr-head' },
          h('span', { className: 'dsh-pr-icon' }, SPARKLE),
          h('span', { className: 'dsh-pr-title' }, t('finalize.title')),
          h('span', { className: 'dsh-pr-badge', 'data-state': state }, t(badgeKey)),
        ),
        h('div', { className: 'dsh-pr-body' },
          failure !== '' ? h('p', { className: 'dsh-pr-error' }, `${t('finalize.errorLabel')}：${failure}`) : null,
          h('pre', { className: 'dsh-pr-prompt' }, prompt === '' ? t('finalize.empty') : prompt),
        ),
        h('div', { className: 'dsh-pr-foot' },
          h('span', { className: 'dsh-pr-hint' }, t('finalize.hint')),
          prompt === '' ? null : h(CopyButton, { text: prompt, t }),
        ),
      ));
    }

    /**
     * Compact, expandable row for the readback tool.
     */
    function ReadOriginalConversationRow(props) {
      const { t, phase, block } = props;
      const [open, setOpen] = useState(false);
      const state = phase === 'preparing' || phase === 'start' ? 'running' : block?.isError ? 'error' : 'done';
      const result = state === 'running' ? '' : textOfContent(block?.content).trim();
      const failure = state === 'error' ? errorText(block, t) : '';
      const preview = result !== '' ? result : failure;
      const badge = state === 'running' ? t('read.running') : state === 'error' ? t('read.error') : t('read.done');

      return h(React.Fragment, null,
        h(Styles),
        h('div', {
          className: 'dsh-pr-card',
          'data-tool': 'read_original_conversation',
          'data-state': state,
          role: 'group',
          'aria-label': t('read.title'),
        },
        h('button', {
          type: 'button',
          className: 'dsh-pr-row',
          'aria-expanded': open,
          onClick: () => setOpen((value) => !value),
        },
        h('span', { className: 'dsh-pr-chevron', 'data-open': open ? 'true' : 'false' }, CHEVRON),
        h('span', { className: 'dsh-pr-icon' }, BOOK),
        h('span', { className: 'dsh-pr-title' }, t('read.title')),
        h('span', { className: 'dsh-pr-sub' }, t('read.hint')),
        h('span', { className: 'dsh-pr-badge', 'data-state': state }, badge),
        ),
        open
          ? h('div', { className: 'dsh-pr-rowBody' },
            failure !== '' ? h('p', { className: 'dsh-pr-error' }, `${t('finalize.errorLabel')}：${failure}`) : null,
            h('pre', { className: 'dsh-pr-result' }, preview === '' ? t('read.empty') : preview),
          )
          : null,
      ));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-ashmake-prompt-refiner: dictionaries');
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview',
          key: 'finalize_prompt',
          locale: NS,
        }, FinalizePromptRow));
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview',
          key: 'read_original_conversation',
          locale: NS,
        }, ReadOriginalConversationRow));
      },
    };
  },
});
