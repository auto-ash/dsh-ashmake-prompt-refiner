/**
 * Host half of the AshMake Prompt Refiner bundle (`dsh-ashmake-prompt-refiner`).
 *
 * For each eligible top-level session this plugin:
 *  - appends a clarification paragraph after every new human prompt;
 *  - registers `finalize_prompt` and `read_original_conversation` on the agent;
 *  - replaces the raw prompt + clarification dialogue on the model surface with
 *    the agent-written prompt once `finalize_prompt` is called, while the
 *    append-origin transcript (what Chat renders) remains visible and
 *    `read_original_conversation` can still read it.
 *
 * The surface replacement is a normal `user/message` with a `replace` surface
 * intent. Chat deliberately builds the human transcript from append-origin
 * messages, so the original bubbles, questions and tool cards stay visible;
 * the model derives its request from the surface, so the working phase sees
 * only the optimized prompt. No custom session event type is introduced.
 *
 * @module dsh-ashmake-prompt-refiner
 */

import { resolveConfig, isEligibleAgent } from './lib/config.js';
import {
  createInstructionMessage,
  isHumanMessage,
  isRefinedEvent,
  planReplacement,
  readOriginalConversation,
} from './lib/core.js';

export const name = 'dsh-ashmake-prompt-refiner';

/** Required Host services. All three exist in the Web profile. */
export const inject = ['agents', 'tools', 'systemPrompt'];

/** Tool name for writing the final prompt and leaving the clarification phase. */
export const FINALIZE_TOOL = 'finalize_prompt';

/** Tool name for retrieving the archived raw prompt and clarification dialogue. */
export const READ_TOOL = 'read_original_conversation';

/** Prompt section order: after plan policy (500), before team policy (600). */
const POLICY_SECTION_ORDER = 550;

/** Shared output schema for both tools: one plain text line block. */
const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
};

/**
 * Build one tool definition for `finalize_prompt`.
 * @param {typeof import('./lib/config.js').DEFAULT_CONFIG} config - resolved config.
 * @param {(agent: any, callId: string, args: any) => string} register - host-side state writer.
 * @returns {object} tool definition accepted by `tools.register`.
 */
function finalizeTool(config, register) {
  return {
    name: FINALIZE_TOOL,
    description: '完成需求澄清后，把本轮需求整理成一份准确、清晰、自包含的最终提示词，并切换到工作阶段。调用后，原始用户提示词与澄清对话会从工作上下文中隐藏，只保留这份提示词；工作阶段需要回查原文时用 read_original_conversation。每个新的用户请求在开始实质工作前调用一次；需求已经清楚时无需提问，直接调用。',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: '准确、清晰、自包含的最终提示词。应写明目标、范围、约束、验收标准、用户刚确认的偏好与必要背景；工作阶段将只看到这份提示词。',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      if (exec?.signal?.aborted) throw new Error('finalize_prompt was aborted');
      if (typeof args?.prompt !== 'string' || args.prompt.trim() === '') {
        throw new Error('prompt must be a non-empty string');
      }
      const prompt = args.prompt.trim();
      if (prompt.length > config.maxPromptChars) {
        throw new Error(`prompt is too long (${prompt.length} chars; limit ${config.maxPromptChars})`);
      }
      const agent = exec?.agent;
      if (agent === undefined) throw new Error('finalize_prompt requires a live agent');
      register(agent, exec.callId, prompt);
      return {
        text: '已登记优化后的提示词。下一步开始，原始提示词与澄清对话会从工作上下文隐藏，只保留这份提示词；请直接开始执行，不要再次向用户确认同一需求。需要核对原始对话时调用 read_original_conversation。',
      };
    },
  };
}

/**
 * Build one tool definition for `read_original_conversation`.
 * @param {typeof import('./lib/config.js').DEFAULT_CONFIG} config - resolved config.
 * @returns {object} tool definition accepted by `tools.register`.
 */
function readTool(config) {
  return {
    name: READ_TOOL,
    description: '读取被优化提示词隐藏的原始用户提示词与澄清对话。默认读取最近一次已归档的轮次；需要核对原始措辞、用户回答或先前约束时调用。最终要求仍以当前优化后的提示词为准。',
    parameters: {
      type: 'object',
      properties: {
        round: {
          type: 'integer',
          minimum: 1,
          description: '要读取的澄清轮次（从 1 开始）。省略时读取最近一轮。',
        },
      },
      additionalProperties: false,
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      if (exec?.signal?.aborted) throw new Error('read_original_conversation was aborted');
      const agent = exec?.agent;
      if (agent === undefined) throw new Error('read_original_conversation requires a live agent');
      let round;
      if (args?.round !== undefined && args.round !== null) {
        if (!Number.isSafeInteger(args.round) || args.round < 1) throw new Error('round must be a positive integer');
        round = args.round;
      }
      const events = agent.session.snapshotEvents();
      const text = readOriginalConversation({
        events,
        round,
        maxChars: config.maxConversationChars,
      });
      return { text };
    },
  };
}

/**
 * Insert the clarification instruction after the last human prompt in a
 * pre-step decision. The original decision fields are preserved.
 * @param {any} decision - final pre-step decision.
 * @param {typeof import('./lib/config.js').DEFAULT_CONFIG} config - resolved config.
 * @returns {any} decision with the instruction appended after the last human prompt.
 */
function appendInstruction(decision, config) {
  if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision;
  let lastHuman = -1;
  for (let index = 0; index < decision.messages.length; index += 1) {
    if (isHumanMessage(decision.messages[index])) lastHuman = index;
  }
  if (lastHuman === -1) return decision;
  const messages = [...decision.messages];
  messages.splice(lastHuman + 1, 0, createInstructionMessage(config));
  return { ...decision, messages };
}

/**
 * Install the plugin on the live Host context.
 * @param {any} ctx - Cordis plugin context.
 * @param {unknown} rawConfig - Loader row config.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig);
  /** @type {Map<any, { toolDisposes: (() => void)[], sectionDispose?: () => void }>} */
  const attached = new Map();
  /** @type {WeakMap<any, { callId: string, prompt: string }>} */
  const pending = new WeakMap();
  /** @type {WeakSet<any>} */
  const warned = new WeakSet();

  const warn = (message, error) => {
    try {
      ctx.logger?.warn?.(`[dsh-ashmake-prompt-refiner] ${message}${error === undefined ? '' : `: ${error instanceof Error ? error.message : String(error)}`}`);
    } catch {
      // Logging must never break the agent loop.
    }
  };

  /**
   * Register the two tools and the workflow section on one eligible agent's scope.
   * @param {any} agent - live agent.
   */
  const attach = (agent) => {
    if (agent === undefined || attached.has(agent)) return;
    if (!isEligibleAgent(agent, config)) return;
    if (agent.ctx === undefined) {
      if (!warned.has(agent)) {
        warned.add(agent);
        warn('agent has no scoped context; skipping tool registration');
      }
      return;
    }
    const entry = { toolDisposes: [] };
    const register = (target, callId, prompt) => {
      if (!isEligibleAgent(target, config)) throw new Error('the ashmake-prompt-refiner workflow is not enabled for this session');
      pending.set(target, { callId, prompt });
    };
    try {
      entry.toolDisposes.push(agent.ctx.tools.register(finalizeTool(config, register)));
      entry.toolDisposes.push(agent.ctx.tools.register(readTool(config)));
      if (config.policySection.trim() !== '') {
        entry.sectionDispose = agent.ctx.systemPrompt.section({
          name: 'ashmake-prompt-refiner:policy',
          order: POLICY_SECTION_ORDER,
          interpolate: false,
          text: config.policySection,
        });
      }
      attached.set(agent, entry);
    } catch (error) {
      for (const dispose of entry.toolDisposes) {
        try { dispose(); } catch { /* ignore cleanup failure */ }
      }
      try { entry.sectionDispose?.(); } catch { /* ignore cleanup failure */ }
      if (!warned.has(agent)) {
        warned.add(agent);
        warn('failed to attach per-agent tools and prompt section', error);
      }
    }
  };

  /**
   * Remove the per-agent registrations and pending state.
   * @param {any} agent - agent leaving or plugin unloading.
   */
  const detach = (agent) => {
    const entry = attached.get(agent);
    pending.delete(agent);
    if (entry === undefined) return;
    attached.delete(agent);
    for (const dispose of entry.toolDisposes) {
      try { dispose(); } catch { /* ignore cleanup failure */ }
    }
    try { entry.sectionDispose?.(); } catch { /* ignore cleanup failure */ }
  };

  /**
   * Apply a pending finalization to the current model surface. Appended during
   * the next pre-step, before the working request is built.
   * @param {any} agent - live agent.
   * @param {number | undefined} turn - current turn number.
   */
  const activatePending = (agent, turn) => {
    const request = pending.get(agent);
    if (request === undefined) return;
    pending.delete(agent);
    const session = agent.session;
    try {
      const events = session.snapshotEvents();
      const surface = [...session.surface.nodes];
      const plan = planReplacement({
        events,
        surface,
        turn,
        prompt: request.prompt,
        callId: request.callId,
        config,
      });
      if (!plan.ok) {
        warn(`could not activate the optimized prompt: ${plan.reason}`);
        return;
      }
      session.append('user/message', plan.message, {
        surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
        sourceEventSeqs: plan.shadowed,
      });
    } catch (error) {
      warn('failed to replace the clarification transcript with the optimized prompt', error);
    }
  };

  ctx.effect(() => {
    for (const agent of ctx.agents.list()) attach(agent);
    return () => {
      for (const agent of [...attached.keys()]) detach(agent);
    };
  }, 'dsh-ashmake-prompt-refiner: per-agent registrations');

  ctx.on('agent/created', ({ agent }) => {
    attach(agent);
  });

  ctx.on('agent/disposed', ({ agent }) => {
    detach(agent);
  });

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision?.kind !== 'enter' || payload.signal?.aborted === true) return decision;
    const agent = payload.agent;
    if (agent === undefined || !attached.has(agent)) return decision;

    // Finish a previous finalize_prompt before the next working request is
    // derived. The new claimed human prompt (if any) is not logged yet, so it
    // cannot be swallowed by this replacement.
    activatePending(agent, payload.turn);

    try {
      return appendInstruction(decision, config);
    } catch (error) {
      warn('failed to append the clarification instruction', error);
      return decision;
    }
  });
}

/** Exported for tests and diagnostics; not part of the model-facing API. */
export const internals = {
  appendInstruction,
  isRefinedEvent,
};
