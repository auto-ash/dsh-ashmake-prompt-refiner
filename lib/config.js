/**
 * Plugin configuration. The bundle deliberately has no `@deepseek-ai/*` value
 * imports: the profile loader supplies those names, and every extra import is
 * another way for a profile-installed bundle to fail to load. Validation is
 * therefore explicit and fails loud.
 *
 * @module dsh-ashmake-prompt-refiner/config
 */

/** Default paragraph appended after every human prompt (model-visible). */
export const DEFAULT_INSTRUCTION = `【需求澄清要求】
有什么问题直接问我；没有的话，就把这个做出来。
- 先判断需求是否足够清楚。如果有会影响做法、范围、验收标准或用户偏好的不明确之处，先直接用 ask_user_question 向我提问；一次把关键问题问清楚，等我回答后再继续，不要自行假设。
- 如果没有需要确认的问题，直接进入下一步。
- 在开始实质工作前，调用 finalize_prompt 写出一份准确、清晰、自包含的提示词；它会替代原始提示词与这段澄清对话进入工作上下文。`;

/** Default per-agent system-prompt section describing the three-step workflow. */
export const DEFAULT_POLICY_SECTION = `## AshMake Prompt Refiner：需求澄清与提示词优化

当一次新的用户请求到达时，按下面的流程工作：

1. **先沟通、再动手**：只要存在会实质影响实现范围、做法、验收标准或用户偏好的不清楚之处，先调用 ask_user_question 向用户提问。问题要具体、可直接回答，一次只问关键项；不要为了提问而提问。需求已经清楚时不要提问，直接进入第 2 步。
2. **拟写最终提示词**：开始实质工作前，必须调用 finalize_prompt，写出一份准确、清晰、自包含的提示词。它应说明目标、范围、约束、验收标准、用户刚确认的偏好和必要背景；不要把用户原话简单复述一遍，要消除歧义。
3. **按优化后的提示词工作**：调用 finalize_prompt 后，原始用户提示词与澄清对话会从你的工作上下文中隐藏，只保留你写的提示词（以“【Agent 优化后的提示词｜已替代原始对话】”开头）。看到这段提示词时，说明澄清阶段已经结束：请直接按它开始工作，不要再次向用户确认同一需求，也不要再次调用 finalize_prompt。
4. **需要时回查原文**：如果之后需要核对用户的原始措辞或之前的回答，调用 read_original_conversation 读取归档的原始对话；最终以优化后的提示词为准。
5. **新的用户需求**：如果用户在你工作期间又发来新需求，按同样的流程处理新需求。已经生效的旧提示词和已完成的工作不会被隐藏。

注意：finalize_prompt 只应在开始工作前调用；不要用“已优化”之类的说法反复向用户复述内部流程。`;

/** Built-in fallback for configuration fields the row omits. */
export const DEFAULT_CONFIG = Object.freeze({
  instruction: DEFAULT_INSTRUCTION,
  policySection: DEFAULT_POLICY_SECTION,
  excludePresets: ['qq-chat', 'qq-chat-v2'],
  includePresets: [],
  maxPromptChars: 20_000,
  maxConversationChars: 20_000,
});

/** Configuration error with a plugin-specific prefix. */
export class ConfigError extends Error {
  /**
   * @param {string} message - what is wrong and what is accepted.
   */
  constructor(message) {
    super(`dsh-ashmake-prompt-refiner config: ${message}`);
    this.name = 'ConfigError';
  }
}

/**
 * @param {unknown} value - candidate configuration.
 * @returns {value is Record<string, unknown>} whether it is a plain record.
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value - candidate input.
 * @param {string} key - configuration key, for diagnostics.
 * @returns {string} a non-empty string.
 */
function requireString(value, key) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`${key} must be a non-empty string, got ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * @param {unknown} value - candidate input.
 * @param {string} key - configuration key, for diagnostics.
 * @returns {string[]} a detached array of non-empty strings.
 */
function requireStringArray(value, key) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw new ConfigError(`${key} must be an array of non-empty strings, got ${JSON.stringify(value)}`);
  }
  return [...value];
}

/**
 * @param {unknown} value - candidate input.
 * @param {string} key - configuration key, for diagnostics.
 * @param {number} fallback - default when omitted.
 * @returns {number} a positive safe integer.
 */
function requirePositiveInteger(value, key, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ConfigError(`${key} must be a positive integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Validate and fill defaults for the row's config.
 * @param {unknown} raw - the row config supplied by the Loader.
 * @returns {typeof DEFAULT_CONFIG} resolved configuration.
 */
export function resolveConfig(raw = {}) {
  if (raw === undefined || raw === null || raw === false) return { ...DEFAULT_CONFIG };
  if (!isRecord(raw)) throw new ConfigError(`config must be an object, got ${JSON.stringify(raw)}`);
  const allowed = ['instruction', 'policySection', 'excludePresets', 'includePresets', 'maxPromptChars', 'maxConversationChars'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      throw new ConfigError(`unknown key ${JSON.stringify(key)}; accepted keys are ${allowed.map((item) => JSON.stringify(item)).join(', ')}`);
    }
  }
  let policySection = DEFAULT_POLICY_SECTION;
  if (raw.policySection !== undefined) {
    if (typeof raw.policySection !== 'string') {
      throw new ConfigError(`policySection must be a string (empty disables it), got ${JSON.stringify(raw.policySection)}`);
    }
    policySection = raw.policySection;
  }
  return {
    instruction: raw.instruction === undefined ? DEFAULT_INSTRUCTION : requireString(raw.instruction, 'instruction'),
    policySection,
    excludePresets: raw.excludePresets === undefined ? [...DEFAULT_CONFIG.excludePresets] : requireStringArray(raw.excludePresets, 'excludePresets'),
    includePresets: raw.includePresets === undefined ? [] : requireStringArray(raw.includePresets, 'includePresets'),
    maxPromptChars: requirePositiveInteger(raw.maxPromptChars, 'maxPromptChars', DEFAULT_CONFIG.maxPromptChars),
    maxConversationChars: requirePositiveInteger(raw.maxConversationChars, 'maxConversationChars', DEFAULT_CONFIG.maxConversationChars),
  };
}

/**
 * Whether a session should receive the clarify/refine workflow.
 * @param {{ session?: { header?: { origin?: string, agentPreset?: string } } }} agent - live agent.
 * @param {typeof DEFAULT_CONFIG} config - resolved configuration.
 * @returns {boolean} true for eligible top-level sessions.
 */
export function isEligibleAgent(agent, config) {
  const header = agent?.session?.header;
  if (header?.origin === 'subagent') return false;
  const preset = typeof header?.agentPreset === 'string' ? header.agentPreset : '';
  if (preset !== '' && config.excludePresets.includes(preset)) return false;
  if (config.includePresets.length > 0 && !config.includePresets.includes(preset)) return false;
  return true;
}
