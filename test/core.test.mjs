import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  REFINED_HEADER,
  createInstructionMessage,
  extractConversation,
  findArchivedRound,
  isHumanMessage,
  planReplacement,
  readOriginalConversation,
} from '../lib/core.js';
import { DEFAULT_CONFIG, resolveConfig } from '../lib/config.js';
import { internals } from '../index.js';
import { Session } from './dsh-session.mjs';

const config = resolveConfig({});

function sysMessage(text) {
  return {
    id: 'sys-1',
    role: 'system',
    content: [{ type: 'text', text }],
    source: { kind: 'system-prompt' },
  };
}

function userMessage(text, rpcId = 'req-1') {
  return {
    id: `user-${rpcId}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user', rpcId },
  };
}

function assistantMessage(text, toolCall) {
  const content = [];
  if (text) content.push({ type: 'text', text });
  if (toolCall) content.push({ type: 'tool-call', id: toolCall.callId, name: toolCall.name, arguments: JSON.stringify(toolCall.args) });
  return {
    id: `assistant-${Math.random().toString(36).slice(2)}`,
    role: 'assistant',
    content,
    source: { kind: 'model', provider: 'test', model: 'test' },
  };
}

function toolResult(callId, text, isError = false) {
  return {
    id: `tool-${callId}`,
    role: 'tool',
    content: [{ type: 'text', text }],
    source: { kind: 'tool', callId },
    toolCallId: callId,
    ...(isError ? { isError: true } : {}),
  };
}

function appendAssistantStep(session, { turn, step, text, toolCall }) {
  session.append('step/start', { turn, step });
  session.append('assistant/message', {
    turn,
    step,
    message: assistantMessage(text, toolCall),
    stream: [],
  }, { surfaceOp: 'append' });
  if (toolCall) {
    session.append('tool/call', {
      turn,
      step,
      callId: toolCall.callId,
      name: toolCall.name,
      arguments: JSON.stringify(toolCall.args),
    });
  }
}

function appendToolResult(session, { turn, step, callId, text, isError = false }) {
  session.append('tool/result', {
    turn,
    step,
    message: toolResult(callId, text, isError),
  }, { surfaceOp: 'append' });
  session.append('step/end', { turn, step });
}

function makeSession() {
  const session = Session.create('session-test');
  session.append('system/message', { turn: 0, step: 0, message: sysMessage('You are a helpful agent.') }, { surfaceOp: 'append' });
  session.append('turn/start', { turn: 1 });
  return session;
}

function addClarificationRound(session, { turn, prompt, question, answer, optimized, finalizeStep = 2 }) {
  const raw = userMessage(prompt, `req-${turn}`);
  session.append('user/message', raw, { surfaceOp: 'append' });
  const rawSeq = session.snapshotEvents().at(-1).seq;
  session.append('user/message', createInstructionMessage(config), { surfaceOp: 'append' });
  appendAssistantStep(session, {
    turn,
    step: 1,
    text: '我先确认一下需求。',
    toolCall: {
      callId: `call-ask-${turn}`,
      name: 'ask_user_question',
      args: { questions: [{ id: 'q1', question, options: [{ label: 'A' }, { label: 'B' }] }] },
    },
  });
  appendToolResult(session, {
    turn,
    step: 1,
    callId: `call-ask-${turn}`,
    text: JSON.stringify({ answers: [{ id: 'q1', selected: ['A'], custom: answer }] }),
  });
  appendAssistantStep(session, {
    turn,
    step: finalizeStep,
    text: '需求已明确。',
    toolCall: {
      callId: `call-fin-${turn}`,
      name: 'finalize_prompt',
      args: { prompt: optimized },
    },
  });
  appendToolResult(session, {
    turn,
    step: finalizeStep,
    callId: `call-fin-${turn}`,
    text: '已登记优化后的提示词。',
  });
  return { rawSeq };
}

function planFor(session, turn, prompt, callId) {
  return planReplacement({
    events: session.snapshotEvents(),
    surface: [...session.surface.nodes],
    turn,
    prompt,
    callId,
    config,
  });
}

function applyPlan(session, plan) {
  assert.equal(plan.ok, true, plan.ok === false ? plan.reason : '');
  session.append('user/message', plan.message, {
    surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
    sourceEventSeqs: plan.shadowed,
  });
}

test('config defaults are complete and invalid values fail loud', () => {
  assert.equal(config.maxPromptChars, 20_000);
  assert.deepEqual(config.excludePresets, ['qq-chat', 'qq-chat-v2']);
  assert.equal(resolveConfig(undefined).instruction, DEFAULT_CONFIG.instruction);
  assert.equal(resolveConfig({ policySection: '' }).policySection, '', 'an empty policy section disables the section');
  assert.throws(() => resolveConfig({ nope: 1 }), /unknown key/);
  assert.throws(() => resolveConfig({ instruction: '' }), /instruction/);
  assert.throws(() => resolveConfig({ policySection: 1 }), /policySection/);
  assert.throws(() => resolveConfig({ maxPromptChars: 0 }), /maxPromptChars/);
  assert.throws(() => resolveConfig({ excludePresets: ['ok', ''] }), /excludePresets/);
});

test('instruction insertion follows only human prompts and ignores the instruction itself', () => {
  assert.equal(isHumanMessage(createInstructionMessage(config)), false);
  assert.equal(isHumanMessage(userMessage('hello')), true);
  const decision = {
    kind: 'enter',
    messages: [
      userMessage('raw'),
      { id: 'ctx', role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } },
    ],
  };
  const next = internals.appendInstruction(decision, config);
  assert.equal(next.messages.length, 3);
  assert.equal(next.messages[1].source.kind, 'ashmake-prompt-refiner/instruction');
  assert.equal(next.messages[1].content[0].text, config.instruction);
  assert.equal(next.messages[2].source.kind, 'runtime-context');
  // The original decision is untouched.
  assert.equal(decision.messages.length, 2);
  // No human prompt: unchanged.
  const noHuman = { kind: 'enter', messages: [decision.messages[1]] };
  assert.equal(internals.appendInstruction(noHuman, config), noHuman);
});

test('finalize replaces the raw prompt and clarification on the model surface, but keeps the transcript', () => {
  const session = makeSession();
  const optimized = '实现一个把用户输入的英文句子转换成大写的命令行工具，输出到 stdout，并附带 3 个单元测试。';
  const { rawSeq } = addClarificationRound(session, {
    turn: 1,
    prompt: '帮我搞个大小写转换的东西',
    question: '你希望是命令行工具还是网页？',
    answer: '命令行，输出到 stdout',
    optimized,
  });

  const surfaceBefore = [...session.surface.nodes];
  assert.equal(surfaceBefore[0], 0, 'system prompt stays at node 0');
  assert.ok(surfaceBefore.includes(rawSeq), 'raw user prompt is on the model surface before finalize');
  const derivedBefore = session.deriveMessages();
  assert.ok(derivedBefore.some((message) => message.role === 'user' && message.content.some((block) => block.text?.includes('帮我搞个大小写转换的东西'))));

  const plan = planFor(session, 1, optimized, 'call-fin-1');
  assert.equal(plan.ok, true);
  assert.equal(plan.round, 1);
  assert.equal(plan.startSeq, rawSeq);
  const ending = session.snapshotEvents().at(-1);
  const finalizeResultSeq = session.surface.nodes.at(-1);
  assert.equal(plan.endSeq, finalizeResultSeq, 'range ends at the finalize tool result on the surface');
  assert.equal(plan.archiveEndSeq, ending.seq, 'archive includes the closing step/end after the tool result');
  assert.ok(plan.shadowed.includes(rawSeq));
  assert.ok(plan.shadowed.includes(finalizeResultSeq));
  assert.ok(!plan.shadowed.includes(0), 'system prompt is never shadowed');

  applyPlan(session, plan);
  assert.equal(session.surface.nodes.length, 2, 'surface is system prompt + optimized prompt');
  const derived = session.deriveMessages();
  assert.equal(derived.length, 2);
  assert.equal(derived[0].role, 'system');
  assert.equal(derived[1].role, 'user');
  assert.ok(derived[1].content[0].text.startsWith(REFINED_HEADER));
  assert.ok(derived[1].content[0].text.includes(optimized));
  assert.ok(!derived.some((message) => message.content.some((block) => block.text?.includes('帮我搞个大小写转换的东西'))), 'raw prompt is hidden from the working model');

  // Append-origin transcript is still in the log for Chat and the read tool.
  const events = session.snapshotEvents();
  const rawEvent = events.find((event) => event.seq === rawSeq);
  assert.equal(rawEvent.surfaceOp, 'append');
  assert.equal(events.filter((event) => event.type === 'user/message' && event.surfaceOp === 'append').length, 2, 'raw prompt + instruction remain append-origin');
  assert.equal(events.some((event) => event.type === 'assistant/message' && event.data.message.content.some((block) => block.text === '我先确认一下需求。')), true);

  const archive = findArchivedRound(events);
  assert.equal(archive.round, 1);
  assert.equal(archive.archiveStartSeq, rawSeq);
  assert.equal(archive.archiveEndSeq, ending.seq);

  const transcript = readOriginalConversation({ events, maxChars: 20_000 });
  assert.match(transcript, /帮我搞个大小写转换的东西/);
  assert.match(transcript, /你希望是命令行工具还是网页/);
  assert.match(transcript, /选中：A；补充：命令行，输出到 stdout/);
  assert.match(transcript, /finalize_prompt/);
  assert.doesNotMatch(transcript, /需求澄清要求/);
});

test('a second human request only replaces its own round; the first optimized prompt survives', () => {
  const session = makeSession();
  const optimized1 = '第一轮：把句子转换成大写。';
  addClarificationRound(session, {
    turn: 1,
    prompt: '第一轮原始需求',
    question: '第一轮问题？',
    answer: '第一轮回答',
    optimized: optimized1,
  });
  applyPlan(session, planFor(session, 1, optimized1, 'call-fin-1'));
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  session.append('turn/start', { turn: 2 });

  const optimized2 = '第二轮：再增加一个 --json 参数。';
  const beforeSecond = session.snapshotEvents().length;
  addClarificationRound(session, {
    turn: 2,
    prompt: '第二轮原始需求',
    question: '第二轮问题？',
    answer: '第二轮回答',
    optimized: optimized2,
  });
  const firstRefinedSeq = session.snapshotEvents().slice(0, beforeSecond).filter((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace').at(-1).seq;
  const plan2 = planFor(session, 2, optimized2, 'call-fin-2');
  assert.equal(plan2.ok, true);
  assert.equal(plan2.round, 2);
  assert.notEqual(plan2.startSeq, firstRefinedSeq);
  assert.ok(!plan2.shadowed.includes(firstRefinedSeq), 'the first optimized prompt is not shadowed by round 2');
  const raw2Seq = session.snapshotEvents().find((event) => event.type === 'user/message' && event.surfaceOp === 'append' && event.data.content[0].text === '第二轮原始需求').seq;
  assert.equal(plan2.startSeq, raw2Seq);

  applyPlan(session, plan2);
  const messages = session.deriveMessages();
  const texts = messages.filter((message) => message.role === 'user').map((message) => message.content[0].text);
  assert.equal(texts.length, 2);
  assert.match(texts[0], /第一轮：把句子转换成大写/);
  assert.match(texts[1], /第二轮：再增加一个 --json 参数/);

  const events = session.snapshotEvents();
  assert.equal(findArchivedRound(events, 1).optimizedPrompt, optimized1);
  assert.equal(findArchivedRound(events, 2).optimizedPrompt, optimized2);
  assert.match(readOriginalConversation({ events, round: 1 }), /第一轮原始需求/);
  assert.match(readOriginalConversation({ events, round: 2 }), /第二轮原始需求/);
  assert.match(readOriginalConversation({ events }), /第二轮原始需求/);
  assert.match(readOriginalConversation({ events, round: 9 }), /没有找到第 9 轮/);
});

test('iterative re-finalization without a new human prompt replaces from the previous optimized prompt', () => {
  const session = makeSession();
  const first = '第一版优化提示词。';
  addClarificationRound(session, {
    turn: 1,
    prompt: '原始需求',
    question: '问题？',
    answer: '回答',
    optimized: first,
  });
  applyPlan(session, planFor(session, 1, first, 'call-fin-1'));
  const firstRefinedSeq = session.snapshotEvents().filter((event) => event.type === 'user/message' && event.surfaceOp?.op === 'replace').at(-1).seq;

  // The agent asks one more question and finalizes again without a new human prompt.
  appendAssistantStep(session, {
    turn: 1,
    step: 3,
    text: '再确认一个细节。',
    toolCall: {
      callId: 'call-ask-extra',
      name: 'ask_user_question',
      args: { questions: [{ id: 'q2', question: '还需要日志吗？' }] },
    },
  });
  appendToolResult(session, {
    turn: 1,
    step: 3,
    callId: 'call-ask-extra',
    text: JSON.stringify({ answers: [{ id: 'q2', custom: '需要' }] }),
  });
  appendAssistantStep(session, {
    turn: 1,
    step: 4,
    text: '更新提示词。',
    toolCall: { callId: 'call-fin-extra', name: 'finalize_prompt', args: { prompt: '第二版优化提示词。' } },
  });
  appendToolResult(session, { turn: 1, step: 4, callId: 'call-fin-extra', text: '已登记优化后的提示词。' });

  const plan = planFor(session, 1, '第二版优化提示词。', 'call-fin-extra');
  assert.equal(plan.ok, true);
  assert.equal(plan.round, 2);
  assert.equal(plan.startSeq, firstRefinedSeq, 'iterative round starts at the previous optimized prompt');
  assert.ok(plan.shadowed.includes(firstRefinedSeq));
  applyPlan(session, plan);

  const userMessages = session.deriveMessages().filter((message) => message.role === 'user');
  assert.equal(userMessages.length, 1);
  assert.match(userMessages[0].content[0].text, /第二版优化提示词/);
  const transcript = readOriginalConversation({ events: session.snapshotEvents(), round: 2 });
  assert.match(transcript, /上一轮优化后的提示词/);
  assert.match(transcript, /还需要日志吗/);
  assert.match(transcript, /第二版优化提示词/);
  assert.doesNotMatch(transcript, /原始需求/);
});

test('a no-question round still replaces only the raw prompt + instruction', () => {
  const session = makeSession();
  session.append('user/message', userMessage('直接写一个 README', 'req-direct'), { surfaceOp: 'append' });
  const rawSeq = session.snapshotEvents().at(-1).seq;
  session.append('user/message', createInstructionMessage(config), { surfaceOp: 'append' });
  appendAssistantStep(session, {
    turn: 1,
    step: 1,
    text: '',
    toolCall: { callId: 'call-fin-direct', name: 'finalize_prompt', args: { prompt: '为本项目写一份 README.md，包含安装、使用、配置三部分。' } },
  });
  appendToolResult(session, { turn: 1, step: 1, callId: 'call-fin-direct', text: '已登记优化后的提示词。' });
  const plan = planFor(session, 1, '为本项目写一份 README.md，包含安装、使用、配置三部分。', 'call-fin-direct');
  assert.equal(plan.ok, true);
  assert.equal(plan.startSeq, rawSeq);
  applyPlan(session, plan);
  assert.equal(session.surface.nodes.length, 2);
  assert.match(readOriginalConversation({ events: session.snapshotEvents() }), /直接写一个 README/);
});

test('extractConversation bounds a huge transcript and keeps the truncation note', () => {
  const session = makeSession();
  const big = 'x'.repeat(500);
  addClarificationRound(session, {
    turn: 1,
    prompt: big,
    question: big,
    answer: big,
    optimized: 'ok',
  });
  const events = session.snapshotEvents();
  const rawSeq = events.find((event) => event.type === 'user/message' && event.surfaceOp === 'append').seq;
  const transcript = extractConversation({
    events,
    startSeq: rawSeq,
    endSeq: events.at(-1).seq,
    maxChars: 700,
  });
  assert.ok(transcript.length <= 700);
  assert.match(transcript, /内容过长，已截断/);
});

test('planReplacement refuses an empty prompt and a round without a human prompt', () => {
  const session = makeSession();
  const noHuman = planFor(session, 1, 'x', 'call-x');
  assert.equal(noHuman.ok, false);
  assert.match(noHuman.reason, /no human prompt|no human/);
  const empty = planFor(session, 1, '   ', 'call-x');
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /empty/);
});
