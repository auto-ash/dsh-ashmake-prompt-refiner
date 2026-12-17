import assert from 'node:assert/strict';
import { test } from 'node:test';

import { apply } from '../index.js';
import { Session } from './dsh-session.mjs';

function sysMessage() {
  return { id: 'sys', role: 'system', content: [{ type: 'text', text: 'system' }], source: { kind: 'system-prompt' } };
}

function humanMessage(text, rpcId = 'req-1') {
  return { id: `user-${rpcId}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user', rpcId } };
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

function toolResult(callId, text) {
  return {
    id: `tool-${callId}`,
    role: 'tool',
    content: [{ type: 'text', text }],
    source: { kind: 'tool', callId },
    toolCallId: callId,
  };
}

function harness() {
  const session = Session.create('session-host-test');
  session.append('system/message', { turn: 0, step: 0, message: sysMessage() }, { surfaceOp: 'append' });
  session.append('turn/start', { turn: 1 });

  const listeners = new Map();
  const tools = new Map();
  const sections = [];
  const cleanups = [];
  const logs = [];

  const agent = {
    session,
    ctx: {
      tools: {
        register(definition) {
          tools.set(definition.name, definition);
          return () => {
            if (tools.get(definition.name) === definition) tools.delete(definition.name);
          };
        },
      },
      systemPrompt: {
        section(section) {
          sections.push(section);
          return () => {
            const index = sections.indexOf(section);
            if (index !== -1) sections.splice(index, 1);
          };
        },
      },
    },
  };

  const ctx = {
    agents: { list: () => [agent] },
    logger: { warn: (...args) => logs.push(args.join(' ')) },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return () => {};
    },
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {};
    },
  };

  apply(ctx, {});
  return {
    session,
    agent,
    tools,
    sections,
    logs,
    async emit(event, payload, next) {
      let handler = async (p, n) => n();
      for (const candidate of listeners.get(event) ?? []) {
        const previous = handler;
        handler = (p, n) => candidate(p, () => previous(p, n));
      }
      return handler(payload, next);
    },
    cleanup() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

function enterNext(extra = []) {
  return async () => ({ kind: 'enter', messages: extra });
}

test('plugin attaches per-agent tools and section, then gates the workflow on eligible agents', () => {
  const h = harness();
  assert.deepEqual([...h.tools.keys()].sort(), ['finalize_prompt', 'read_original_conversation']);
  assert.equal(h.sections.length, 1);
  assert.equal(h.sections[0].name, 'ashmake-prompt-refiner:policy');
  assert.equal(h.sections[0].interpolate, false);
  h.cleanup();
  assert.equal(h.tools.size, 0);
  assert.equal(h.sections.length, 0);
});

test('a QQ or subagent session gets no tools, no section, and no appended instruction', async () => {
  for (const header of [{ agentPreset: 'qq-chat-v2' }, { origin: 'subagent', agentPreset: 'standard' }]) {
    const h = harness();
    // Rebuild the agent's header for the eligibility check by replacing the
    // harness session header object is not possible (frozen); simulate with a
    // fresh harness that exposes a header before apply.
    h.cleanup();
    const session = Session.create('session-filter-test');
    session.append('system/message', { turn: 0, step: 0, message: sysMessage() }, { surfaceOp: 'append' });
    session.append('turn/start', { turn: 1 });
    session.append('user/message', humanMessage('hello'), { surfaceOp: 'append' });
    const tools = new Map();
    const sections = [];
    const listeners = [];
    const agent = {
      session: { ...session, header: { ...session.header, ...header }, snapshotEvents: () => session.snapshotEvents(), surface: session.surface },
      ctx: {
        tools: {
          register(definition) {
            tools.set(definition.name, definition);
            return () => tools.delete(definition.name);
          },
        },
        systemPrompt: {
          section(section) {
            sections.push(section);
            return () => {};
          },
        },
      },
    };
    // Use a minimal facade object that keeps the real Session methods.
    agent.session = Object.assign(Object.create(Object.getPrototypeOf(session)), session, {
      header: { ...session.header, ...header },
    });
    assert.equal(agent.session.header.agentPreset, header.agentPreset ?? 'standard');
    apply({
      agents: { list: () => [agent] },
      logger: { warn: () => {} },
      effect: (fn) => {
        const cleanup = fn();
        return () => { cleanup?.(); };
      },
      on: (event, handler) => {
        if (event === 'agent/pre-step') listeners.push(handler);
        return () => {};
      },
    }, {});
    assert.equal(tools.size, 0);
    assert.equal(sections.length, 0);
    const decision = { kind: 'enter', messages: [humanMessage('hello')] };
    const result = await listeners[0]({ agent, turn: 1, signal: { aborted: false } }, async () => decision);
    assert.deepEqual(result, decision);
  }
});

test('pre-step appends the hidden instruction after the last human prompt', async () => {
  const h = harness();
  const human = humanMessage('帮我做一个网页');
  const runtime = { id: 'rt', role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } };
  const decision = await h.emit('agent/pre-step', { agent: h.agent, turn: 1, signal: { aborted: false } }, enterNext([human, runtime]));
  assert.equal(decision.kind, 'enter');
  assert.equal(decision.messages.length, 3);
  assert.equal(decision.messages[0], human);
  assert.equal(decision.messages[1].source.kind, 'ashmake-prompt-refiner/instruction');
  assert.match(decision.messages[1].content[0].text, /有什么问题直接问我/);
  assert.equal(decision.messages[2], runtime);
  h.cleanup();
});

test('finalize_prompt tool result is followed by a surface replacement on the next pre-step; read tool sees the archive', async () => {
  const h = harness();
  const raw = humanMessage('做一个能导出 CSV 的记账工具', 'req-csv');
  // Simulate the loop: pre-step builds the batch, then appends it.
  const decision = await h.emit('agent/pre-step', { agent: h.agent, turn: 1, signal: { aborted: false } }, enterNext([raw]));
  for (const message of decision.messages) h.session.append('user/message', message, { surfaceOp: 'append' });
  const rawSeq = h.session.snapshotEvents().find((event) => event.type === 'user/message' && event.data.source.kind === 'user').seq;

  h.session.append('step/start', { turn: 1, step: 1 });
  h.session.append('assistant/message', {
    turn: 1,
    step: 1,
    message: assistantMessage('', { callId: 'call-fin', name: 'finalize_prompt', args: { prompt: '实现一个本地记账网页，支持新增支出并导出 CSV。' } }),
    stream: [],
  }, { surfaceOp: 'append' });
  h.session.append('tool/call', {
    turn: 1,
    step: 1,
    callId: 'call-fin',
    name: 'finalize_prompt',
    arguments: JSON.stringify({ prompt: '实现一个本地记账网页，支持新增支出并导出 CSV。' }),
  });
  const result = await h.tools.get('finalize_prompt').execute(
    { prompt: '实现一个本地记账网页，支持新增支出并导出 CSV。' },
    { agent: h.agent, callId: 'call-fin', signal: { aborted: false } },
  );
  assert.match(result.text, /已登记优化后的提示词/);
  h.session.append('tool/result', {
    turn: 1,
    step: 1,
    message: toolResult('call-fin', result.text),
  }, { surfaceOp: 'append' });
  h.session.append('step/end', { turn: 1, step: 1 });

  assert.ok(h.session.deriveMessages().some((message) => message.content.some((block) => block.text?.includes('做一个能导出 CSV 的记账工具'))));

  // The next pre-step activates the pending optimized prompt before the model request is built.
  const next = await h.emit('agent/pre-step', { agent: h.agent, turn: 1, signal: { aborted: false } }, enterNext([]));
  assert.equal(next.kind, 'enter');
  const messages = h.session.deriveMessages();
  assert.equal(messages.length, 2, 'system prompt + optimized prompt');
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content[0].text, /实现一个本地记账网页，支持新增支出并导出 CSV/);
  assert.ok(!messages.some((message) => message.content.some((block) => block.text?.includes('做一个能导出 CSV 的记账工具'))));
  assert.ok(h.session.surface.nodes.includes(rawSeq) === false);

  const readResult = await h.tools.get('read_original_conversation').execute(
    {},
    { agent: h.agent, callId: 'call-read', signal: { aborted: false } },
  );
  assert.match(readResult.text, /第 1 轮/);
  assert.match(readResult.text, /做一个能导出 CSV 的记账工具/);
  assert.match(readResult.text, /finalize_prompt/);
  assert.match(readResult.text, /实现一个本地记账网页/);

  const round2 = await h.tools.get('read_original_conversation').execute(
    { round: 1 },
    { agent: h.agent, callId: 'call-read-2', signal: { aborted: false } },
  );
  assert.match(round2.text, /做一个能导出 CSV 的记账工具/);
  h.cleanup();
});
