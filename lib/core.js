/**
 * Pure AshMake Prompt Refiner logic: instruction messages, surface-replacement
 * plans, and readable transcripts for archived clarification rounds.
 *
 * No `@deepseek-ai/*` imports live here. The only runtime import is Node's
 * UUID helper, so the module can be exercised against a real Session in tests
 * and loaded by the Host without relying on the profile loader's module table.
 *
 * @module dsh-ashmake-prompt-refiner/core
 */

import { randomUUID } from 'node:crypto';

/** Marker placed on every optimized prompt's source. */
export const REFINER_VERSION = 1;

/** Source kind for the hidden clarification instruction appended after a user prompt. */
export const INSTRUCTION_SOURCE_KIND = 'ashmake-prompt-refiner/instruction';

/** Prefix for the synthetic request id on an optimized-prompt user message. */
export const REFINED_RPC_PREFIX = 'ashmake-prompt-refiner:';

/** Visible opening of an optimized prompt. The model and client checks share it. */
export const REFINED_HEADER = '【Agent 优化后的提示词｜已替代原始对话】';

/** Background note appended to the optimized prompt shown to the working agent. */
export const REFINED_FOOTER = '以上是需求澄清后确定的最终提示词，已替代原始用户提示词与澄清对话进入工作上下文。请直接按此执行，不要再次向用户确认同一需求。原始对话已归档；如需核对，调用 read_original_conversation。';

const MAX_TRANSCRIPT_TAIL = 160;

/**
 * @param {unknown} value - candidate value.
 * @returns {value is Record<string, any>} whether it is a plain record.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Join the text blocks of one message.
 * @param {{ content?: readonly { type?: string, text?: string }[] }} message - message.
 * @returns {string} concatenated text.
 */
export function messageText(message) {
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/**
 * Whether a claimed user message is a human prompt. The Web API adds an
 * `rpcId`, while direct runners (for example the headless CLI) omit it; both
 * remain source kind `user` and both deserve the clarification workflow.
 * Plugin-created instruction/replacement/context messages use other source
 * kinds or carry `promptRefiner`, so they never match here.
 * @param {any} message - message passed to agent/pre-step.
 * @returns {boolean} true for a real human prompt.
 */
export function isHumanMessage(message) {
  const source = message?.source;
  return message?.role === 'user'
    && source?.kind === 'user'
    && source.promptRefiner === undefined;
}

/**
 * Whether a stored event is an append-origin human prompt.
 * @param {any} event - Session event.
 * @returns {boolean} true for a stored human prompt.
 */
export function isHumanPromptEvent(event) {
  return event?.type === 'user/message'
    && event.surfaceOp === 'append'
    && event.data?.source?.kind === 'user'
    && event.data.source.promptRefiner === undefined;
}

/**
 * Whether an event is our replacement user message that carries the optimized prompt.
 * @param {any} event - Session event.
 * @returns {boolean} true for an applied optimized prompt.
 */
export function isRefinedEvent(event) {
  return event?.type === 'user/message'
    && isRecord(event.surfaceOp)
    && event.surfaceOp.op === 'replace'
    && event.data?.source?.kind === 'user'
    && event.data?.source?.promptRefiner?.version === REFINER_VERSION;
}

/**
 * Whether an event is the hidden instruction appended after a human prompt.
 * @param {any} event - Session event.
 * @returns {boolean} true for the instruction message.
 */
export function isInstructionEvent(event) {
  return event?.type === 'user/message'
    && event.surfaceOp === 'append'
    && event.data?.source?.kind === INSTRUCTION_SOURCE_KIND;
}

/**
 * Create the hidden instruction message appended after a new human prompt.
 * The source kind is not `user`, so Chat renders it as a hidden context row
 * and never as a user bubble; the model still receives it as a user-role turn.
 * @param {typeof import('./config.js').DEFAULT_CONFIG} config - resolved config.
 * @returns {any} a fresh user-role message for `agent/pre-step`.
 */
export function createInstructionMessage(config) {
  return {
    id: `msg-pr-inst-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: config.instruction }],
    source: { kind: INSTRUCTION_SOURCE_KIND, promptRefiner: { version: REFINER_VERSION, role: 'instruction' } },
  };
}

/**
 * Compose the user-role message that replaces the raw dialogue on the model surface.
 * @param {string} prompt - optimized prompt written by the agent.
 * @returns {string} annotated replacement text.
 */
export function composeReplacementText(prompt) {
  return `${REFINED_HEADER}\n\n${prompt.trim()}\n\n---\n${REFINED_FOOTER}`;
}

/**
 * Find the start of the clarification round that the pending finalization closes.
 *
 * The round starts at the first human prompt after the previous optimized
 * prompt (or the first human prompt of the current turn). An iterative
 * re-finalization without a new human prompt replaces from the previous
 * optimized prompt onward.
 *
 * @param {readonly any[]} events - complete Session log, ascending.
 * @param {readonly number[]} surface - current surface seqs.
 * @param {number | undefined} turn - turn of the pending pre-step.
 * @returns {{ startSeq: number, turnStartSeq: number, lastRefinedSeq: number | null, round: number } | null} range seed.
 */
export function locateRoundStart(events, surface, turn) {
  let turnStartSeq = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === 'turn/start' && (turn === undefined || event.data?.turn === turn)) {
      turnStartSeq = event.seq;
      break;
    }
  }

  let lastRefinedSeq = null;
  let round = 1;
  for (const event of events) {
    if (!isRefinedEvent(event)) continue;
    lastRefinedSeq = event.seq;
    const recorded = Number(event.data.source.promptRefiner.round);
    if (Number.isInteger(recorded) && recorded >= round) round = recorded + 1;
  }

  const searchFrom = Math.max(lastRefinedSeq ?? -1, turnStartSeq - 1);
  const firstHuman = events.find((event) => event.seq > searchFrom && isHumanPromptEvent(event));

  let startSeq;
  if (firstHuman !== undefined) startSeq = firstHuman.seq;
  else if (lastRefinedSeq !== null && lastRefinedSeq >= turnStartSeq) startSeq = lastRefinedSeq;
  else return null;

  if (!surface.includes(startSeq)) return null;
  return { startSeq, turnStartSeq, lastRefinedSeq, round };
}

/**
 * Plan the surface-replacement event for a finished clarification round.
 * The caller appends the returned message with the returned surface intent.
 *
 * @param {{ events: readonly any[], surface: readonly number[], turn?: number, prompt: string, callId: string, config: { maxPromptChars?: number } }} input - current session view and prompt.
 * @returns {{ ok: true, message: any, startSeq: number, endSeq: number, shadowed: number[], round: number, archiveStartSeq: number, archiveEndSeq: number } | { ok: false, reason: string }} plan.
 */
export function planReplacement(input) {
  const prompt = String(input.prompt ?? '').trim();
  if (prompt === '') return { ok: false, reason: 'optimized prompt is empty' };
  const maxChars = input.config?.maxPromptChars ?? 20_000;
  if (prompt.length > maxChars) {
    return { ok: false, reason: `optimized prompt is too long (${prompt.length} chars; limit ${maxChars})` };
  }

  const events = [...input.events];
  const surface = [...input.surface];
  if (events.length === 0 || surface.length === 0) return { ok: false, reason: 'the session has no events or surface' };

  const range = locateRoundStart(events, surface, input.turn);
  if (range === null) return { ok: false, reason: 'no human prompt or previous optimized prompt is available on the surface' };

  const startIdx = surface.indexOf(range.startSeq);
  if (startIdx === -1) return { ok: false, reason: `round start seq ${range.startSeq} is not on the current surface` };
  // Never shadow the system prompt at surface node 0.
  if (startIdx === 0) return { ok: false, reason: 'round start would shadow the system prompt' };
  const endIdx = surface.length - 1;
  if (endIdx < startIdx) return { ok: false, reason: 'the current surface ends before the round start' };

  const endSeq = surface[endIdx];
  const shadowed = surface.slice(startIdx);
  const lastEventSeq = events[events.length - 1].seq;
  const replacementText = composeReplacementText(prompt);
  const message = {
    id: `msg-pr-refined-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: replacementText }],
    source: {
      kind: 'user',
      rpcId: `${REFINED_RPC_PREFIX}${randomUUID()}`,
      promptRefiner: {
        version: REFINER_VERSION,
        round: range.round,
        callId: input.callId,
        archiveStartSeq: range.startSeq,
        archiveEndSeq: lastEventSeq,
        optimizedPrompt: prompt,
      },
    },
  };

  return {
    ok: true,
    message,
    startSeq: range.startSeq,
    endSeq,
    shadowed,
    round: range.round,
    archiveStartSeq: range.startSeq,
    archiveEndSeq: lastEventSeq,
  };
}

/**
 * Locate an archived round by number, or the newest archived round.
 * @param {readonly any[]} events - Session log.
 * @param {number | undefined} requestedRound - 1-based round, or undefined for newest.
 * @returns {{ event: any, round: number, archiveStartSeq: number, archiveEndSeq: number, optimizedPrompt: string } | null} archive metadata.
 */
export function findArchivedRound(events, requestedRound) {
  const refined = events.filter(isRefinedEvent);
  if (refined.length === 0) return null;
  let chosen;
  if (requestedRound === undefined || requestedRound === null) {
    chosen = refined[refined.length - 1];
  } else {
    chosen = refined.find((event) => Number(event.data.source.promptRefiner.round) === requestedRound);
    if (chosen === undefined && requestedRound >= 1 && requestedRound <= refined.length) chosen = refined[requestedRound - 1];
  }
  if (chosen === undefined) return null;
  const meta = chosen.data.source.promptRefiner;
  const points = [];
  for (const event of events) {
    if (event.type === 'user/message' && event.data?.source?.promptRefiner?.version === REFINER_VERSION) {
      points.push(event);
    }
  }
  const round = Number.isInteger(Number(meta.round)) ? Number(meta.round) : points.indexOf(chosen) + 1;
  return {
    event: chosen,
    round,
    archiveStartSeq: Number.isInteger(meta.archiveStartSeq) ? meta.archiveStartSeq : chosen.seq,
    archiveEndSeq: Number.isInteger(meta.archiveEndSeq) ? meta.archiveEndSeq : chosen.seq - 1,
    optimizedPrompt: typeof meta.optimizedPrompt === 'string' ? meta.optimizedPrompt : messageText(chosen.data).replace(REFINED_HEADER, '').trim(),
  };
}

/**
 * Render one question batch and its answers as readable Chinese lines.
 * @param {readonly any[]} questions - ask_user_question questions.
 * @param {readonly any[]} answers - submitted answer items.
 * @returns {string} formatted batch.
 */
function formatQuestionBatch(questions, answers) {
  const lines = [];
  if (Array.isArray(questions) && questions.length > 0) {
    lines.push('Agent 提问：');
    questions.forEach((question, index) => {
      lines.push(`${index + 1}. ${String(question?.question ?? '（无题目）')}`);
      if (Array.isArray(question?.options) && question.options.length > 0) {
        lines.push(`   选项：${question.options.map((option) => String(option?.label ?? '')).filter(Boolean).join(' / ')}`);
      }
    });
  }
  if (Array.isArray(answers) && answers.length > 0) {
    lines.push('用户回答：');
    const byId = new Map(answers.map((answer) => [answer?.id, answer]));
    if (Array.isArray(questions) && questions.length > 0) {
      questions.forEach((question, index) => {
        const answer = byId.get(question?.id);
        if (answer === undefined) {
          lines.push(`${index + 1}. （未回答）`);
          return;
        }
        const selected = Array.isArray(answer.selected) && answer.selected.length > 0 ? answer.selected.join('、') : '';
        const custom = typeof answer.custom === 'string' && answer.custom.trim() !== '' ? answer.custom.trim() : '';
        const text = [selected === '' ? '' : `选中：${selected}`, custom === '' ? '' : `补充：${custom}`].filter(Boolean).join('；');
        lines.push(`${index + 1}. ${text === '' ? '（跳过）' : text}`);
      });
    } else {
      answers.forEach((answer, index) => {
        const selected = Array.isArray(answer?.selected) ? answer.selected.join('、') : '';
        const custom = typeof answer?.custom === 'string' ? answer.custom : '';
        lines.push(`${index + 1}. ${[selected, custom].filter(Boolean).join('；') || '（跳过）'}`);
      });
    }
  }
  return lines.join('\n');
}

/**
 * Read the text blocks of a tool result.
 * @param {any} event - tool/result event.
 * @returns {string} result text.
 */
function toolResultText(event) {
  return messageText(event?.data?.message);
}

/**
 * Parse a JSON value, returning undefined on failure.
 * @param {unknown} text - candidate JSON.
 * @returns {any} parsed value or undefined.
 */
function tryJson(text) {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Build a readable transcript of the hidden user/agent dialogue in one round.
 * @param {{ events: readonly any[], startSeq: number, endSeq: number, maxChars?: number }} input - archive range and bound.
 * @returns {string} transcript text.
 */
export function extractConversation(input) {
  const maxChars = input.maxChars ?? 20_000;
  const events = input.events.filter((event) => event.seq >= input.startSeq && event.seq <= input.endSeq);
  const calls = new Map();
  const emittedQuestionCalls = new Set();
  const parts = [];

  const emitQuestions = (call, resultEvent) => {
    if (call === undefined) return;
    const callId = call.data.callId;
    if (emittedQuestionCalls.has(callId)) return;
    emittedQuestionCalls.add(callId);
    const args = tryJson(call.data.arguments) ?? {};
    const questions = Array.isArray(args.questions) ? args.questions : [];
    const raw = resultEvent === undefined ? '' : toolResultText(resultEvent);
    const parsed = tryJson(raw);
    if (resultEvent?.data?.message?.isError === true || resultEvent?.data?.error !== undefined) {
      parts.push(`${formatQuestionBatch(questions, [])}\n（提问未完成：${raw.split('\n')[0]?.slice(0, 200) || '工具调用失败'}）`);
      return;
    }
    if (parsed !== undefined && Array.isArray(parsed.answers)) {
      parts.push(formatQuestionBatch(questions, parsed.answers));
      return;
    }
    if (parsed !== undefined && parsed.pending === true) {
      parts.push(`${formatQuestionBatch(questions, [])}\n（问题尚未回答，等待用户后续回复）`);
      return;
    }
    if (raw.trim() !== '') {
      parts.push(`${formatQuestionBatch(questions, [])}\n用户回答：${raw.trim().slice(0, 2000)}`);
      return;
    }
    parts.push(formatQuestionBatch(questions, []));
  };

  for (const event of events) {
    if (isRefinedEvent(event)) {
      const text = messageText(event.data).trim();
      if (text !== '') parts.push(`【上一轮优化后的提示词】\n${text}`);
      continue;
    }
    if (event.type === 'user/message' && event.surfaceOp === 'append') {
      const source = event.data?.source ?? {};
      if (source.kind === INSTRUCTION_SOURCE_KIND) continue;
      if (source.kind === 'user') {
        const text = messageText(event.data).trim();
        if (text !== '') parts.push(`用户：\n${text}`);
        continue;
      }
      if (source.kind === 'user-question-reply') {
        const parsed = tryJson(messageText(event.data));
        if (parsed !== undefined && Array.isArray(parsed.answers)) {
          emittedQuestionCalls.add(source.callId);
          parts.push(formatQuestionBatch(Array.isArray(parsed.questions) ? parsed.questions : [], parsed.answers));
        } else {
          const text = messageText(event.data).trim();
          if (text !== '') parts.push(`用户回答：\n${text}`);
        }
        continue;
      }
      continue;
    }

    if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
      const text = messageText(event.data?.message).trim();
      if (text !== '') parts.push(`Agent：\n${text}`);
      continue;
    }

    if (event.type === 'tool/call') {
      calls.set(event.data.callId, event);
      continue;
    }

    if (event.type === 'tool/result') {
      const callId = event.data?.message?.source?.callId ?? event.data?.message?.toolCallId;
      const call = calls.get(callId);
      if (call === undefined) continue;
      if (call.data.name === 'ask_user_question') {
        emitQuestions(call, event);
        continue;
      }
      if (call.data.name === 'finalize_prompt') {
        const args = tryJson(call.data.arguments) ?? {};
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        if (prompt !== '') parts.push(`Agent 优化后的提示词（finalize_prompt）：\n${prompt}`);
      }
    }
  }

  if (parts.length === 0) return '（这段归档区间内没有可读的用户/Agent 对话。）';
  let text = parts.join('\n\n');
  if (text.length > maxChars) {
    const tail = '\n\n…（内容过长，已截断）';
    text = text.slice(0, Math.max(0, maxChars - tail.length)).trimEnd() + tail;
  }
  return text;
}

/**
 * Render the result of the `read_original_conversation` tool.
 * @param {{ events: readonly any[], round?: number, maxChars?: number }} input - session log and requested round.
 * @returns {string} tool text.
 */
export function readOriginalConversation(input) {
  const events = input.events;
  const requested = input.round;
  const available = events.filter(isRefinedEvent).map((event) => Number(event.data.source.promptRefiner.round)).filter(Number.isInteger);
  const archived = findArchivedRound(events, requested);
  if (archived === null) {
    if (requested !== undefined) {
      return `没有找到第 ${requested} 轮已归档的原始对话。${available.length > 0 ? `当前可用轮次：${available.join(', ')}。` : '当前还没有任何已归档的对话。'}`;
    }
    return '当前还没有已归档的原始对话：原始提示词与澄清记录仍在工作上下文中，或本轮尚未调用 finalize_prompt。';
  }
  const transcript = extractConversation({
    events,
    startSeq: archived.archiveStartSeq,
    endSeq: archived.archiveEndSeq,
    maxChars: input.maxChars ?? 20_000,
  });
  return [
    `【已归档的原始对话｜第 ${archived.round} 轮】`,
    '说明：以下内容已被优化后的提示词替代，从工作上下文中隐藏；仅在需要核对原始要求时参考，最终以优化后的提示词为准。',
    '',
    transcript,
  ].join('\n');
}
