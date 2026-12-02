import { Budget } from './budget.ts';
import { qwen27UpperBound } from './allowance.ts';
import { jsonRequest, HttpFailure } from './http.ts';
import { INTENT_SCHEMA, parseJson, validateIntent } from './contracts.ts';
import type { Intent, Message } from './contracts.ts';
import type { ModelConfig } from './config.ts';
export const PROMPT_VERSION = 'intent-r3.0';
export type SourceChoice = string | {id: string; name: string};
export class IntentFailure extends Error {
  transportOk: boolean;
  constructor(transportOk: boolean) { super('intent response rejected'); this.transportOk = transportOk; }
}
export class ModelClient {
  config: ModelConfig; fetcher: typeof fetch; timeoutMs: number;
  calls: { elapsedMs: number; transportOk: boolean; responseShapeOk: boolean; httpStatus: number | null; usage: Record<string, number> | null; returnedModel: string | null; neuronReserveUpperBound: number | null; failureDiagnostic: { providerCodes: (string | number)[]; category: string; retryAfter: string | null } | null }[] = [];
  constructor(config: ModelConfig, fetcher: typeof fetch = fetch, timeoutMs = 20_000) { if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) throw new Error('invalid model timeout'); this.config = config; this.fetcher = fetcher; this.timeoutMs = timeoutMs; }
  async chat(messages: Message[], budget: Budget, extra: Record<string, unknown> = {}) {
    budget.reserve('model');
    const c = this.config;
    // The endpoint may be a full /chat/completions URL or its base; {account} is substituted for
    // templates that place the account id in the path (Cloudflare).
    const target = c.account && c.endpoint.includes('{account}') ? c.endpoint.replace('{account}', encodeURIComponent(c.account)) : c.endpoint;
    let url: URL; try { url = new URL(target); } catch { throw new Error('invalid model endpoint'); }
    if (!/\/chat\/completions\/?$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
    const started = Date.now();
    const record: ModelClient['calls'][number] = {elapsedMs: 0, transportOk: false, responseShapeOk: false, httpStatus: null, usage: null, returnedModel: null, neuronReserveUpperBound: c.preset === 'cloudflare' && c.model === '@cf/qwen/qwen3.8-27b' ? qwen27UpperBound(messages, extra) : null, failureDiagnostic: null};
    this.calls.push(record);
    try {
      const raw = await jsonRequest(url, { method: 'POST', headers: { authorization: `Bearer ${c.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: c.model, messages, ...(c.tokenLimitParam === 'max_completion_tokens' ? {max_completion_tokens: c.maxOutputTokens ?? 1800} : {max_tokens: c.maxOutputTokens ?? 1800}), temperature: 0, ...(c.reasoningEffort ? { reasoning_effort: c.reasoningEffort } : {}), ...extra }) }, budget, this.fetcher, 200_000, this.timeoutMs, status => { record.httpStatus = status; record.transportOk = status >= 200 && status < 300; });
      const message = raw?.choices?.[0]?.message;
      if (!message || typeof message !== 'object' || (message.content != null && typeof message.content !== 'string') || (message.tool_calls != null && !Array.isArray(message.tool_calls))) throw new Error('unsupported model response shape');
      const usage = raw.usage && typeof raw.usage === 'object' ? Object.fromEntries(Object.entries(raw.usage).filter(([k, v]) => /^[a-z_]{1,60}$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0)) as Record<string, number> : null;
      record.responseShapeOk = true; record.usage = usage && Object.keys(usage).length ? usage : null; record.returnedModel = typeof raw.model === 'string' ? raw.model.slice(0, 160) : null;
      return message;
    } catch (error) { if (error instanceof HttpFailure) { record.httpStatus = error.status; record.failureDiagnostic = {...error.diagnostic, retryAfter: error.retryAfter}; } throw error; }
    finally { record.elapsedMs = Date.now() - started; }
  }
}
export function intentMessages(messages: Message[], siteIds: SourceChoice[] = []): Message[] {
  if (!messages.length || messages.length > 40 || messages.some(m => !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string') || messages.at(-1)?.role !== 'user' || messages.reduce((n, m) => n + m.content.length, 0) > 16_000) throw new Error('invalid or oversized conversation');
  return [{ role: 'system', content: `你是资源搜索的意图解析器，只返回一个JSON对象，不搜索、不回答用户、不输出推理。协议版本${PROMPT_VERSION}。\n识别作品名、媒体和用户想要的资源形态与明确限制。未知媒体用[]；不要仅凭编号、发行平台或站点猜媒体。subject去掉搜索指令但保留作品名。未知标量为null。needsClarification仅用于没有可检索目标、缺失指代或无法识别的来源。同名作品、续作、原声带及不同版本无需澄清，保留目标并检索后并列展示，不自行选定唯一身份。\n资源形态forms是用户明确想要的产出类型，可多选（≤4）：信息页info、官方入口official、完整作品full_work、字幕subtitle、补丁patch、模组mod、合集collection、在线播放play、磁力下载magnet、网盘下载netdisk、商店页面store。只提取用户明确表达的形态，未表达用[]。\n按完整对话保留尚未被用户撤销的限制，撤销后移除；助手的猜测不是用户条件。claims给出每项明确条件的原句引用与userTurn（只在user消息中从0计数）。任何非空约束、媒体和形态都要有原句依据。引用只是可追溯记录，不能代替准确理解。\n站点范围：只在=only、优先=prefer、未指定=any。站点仅可取以下注册表，用name识别用户所指来源并返回对应id：${JSON.stringify(siteIds)}。未登记站点需澄清；不得猜ID。any时siteIds=[]。\n遵守以下结构，禁止额外字段：${JSON.stringify(INTENT_SCHEMA)}` }, ...messages.map(m => ({ role: m.role, content: m.content }))];
}
export async function extractIntent(client: ModelClient, messages: Message[], budget: Budget, siteChoices: SourceChoice[] = [], repair = false): Promise<{intent: Intent; repaired: boolean}> {
  const siteIds=siteChoices.map(s=>typeof s==='string'?s:s.id);
  const prompt = intentMessages(messages, siteChoices);
  const format = client.config.jsonMode === 'json_object' ? { response_format: { type: 'json_object' } } : {};
  let received = false;
  for (let attempt = 0; attempt < (repair ? 2 : 1); attempt++) {
    let response;
    try { response = await client.chat(prompt, budget, format); received = true; } catch { throw new IntentFailure(received || client.calls.some(c => c.transportOk)); }
    try {
      if (response.tool_calls?.length) throw new Error('unexpected tools');
      const intent = validateIntent(parseJson(response.content ?? ''), messages);
      if ([...intent.constraints.siteIds, ...intent.constraints.excludedSiteIds].some(id => !siteIds.includes(id))) throw new Error('unregistered source ID');
      return { intent, repaired: attempt === 1 };
    } catch {
      // No untrusted response or detailed parser error is reflected back into the prompt.
      if (attempt === 0 && repair) prompt.push({ role: 'user', content: '上次输出未通过结构、引用或站点ID校验。请重新按原始对话和协议返回完整JSON。只允许这一次修复。' });
    }
  }
  throw new IntentFailure(received);
}
export async function probeTools(client: ModelClient, budget: Budget) {
  const sentinel = 'probe-local-echo-7';
  const messages: Message[] = [{role: 'system', content: 'Capability test. Call probe_echo exactly once with the supplied value. After the tool responds, output only that value.'}, {role: 'user', content: sentinel}];
  const tool = { type: 'function', function: { name: 'probe_echo', description: 'Local echo, no network or side effects.', parameters: {type: 'object', properties: {input: {type:'string'}}, required: ['input'], additionalProperties: false} } };
  const first = await client.chat(messages, budget, { tools: [tool], tool_choice: { type: 'function', function: { name: 'probe_echo' } } });
  const calls = first.tool_calls;
  if (!Array.isArray(calls) || calls.length !== 1) return { functionCallOk: false, roundtripOk: false };
  const call = calls[0];
  let args;
  try { args = JSON.parse(call.function?.arguments); } catch { return { functionCallOk: false, roundtripOk: false }; }
  if (call.type !== 'function' || call.function?.name !== 'probe_echo' || typeof call.id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(call.id) || !args || Object.keys(args).length !== 1 || args.input !== sentinel) return { functionCallOk: false, roundtripOk: false };
  messages.push({role: 'assistant', content: first.content ?? '', tool_calls: calls}, {role: 'tool', tool_call_id: call.id, content: args.input});
  const final = await client.chat(messages, budget);
  return { functionCallOk: true, roundtripOk: !final.tool_calls?.length && final.content?.trim() === sentinel };
}
