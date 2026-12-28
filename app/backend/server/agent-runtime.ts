import { taskTools, type TaskContext } from './agent-tools.ts';
import { countUsage, currentRun, logEvent, recordAgentRun } from './agent-log.ts';
import { inputUsage, measuredTokens } from './agent-usage.ts';
import { Agent, Runner, ToolCallError, Usage, type AgentInputItem, type AgentOptions, type Model, type ModelRequest, type protocol } from '@openai/agents-core';
import { AppError } from '../core/errors.ts';

const runner = new Runner({ tracingDisabled: true, traceIncludeSensitiveData: false });

export function streamingModel(stream: Model['getStreamedResponse']): Model {
  return {
    getStreamedResponse: stream,
    async getResponse(request) {
      for await (const event of stream(request)) {
        if (event.type === 'response_done') {
          const { id, usage, output } = event.response;
          return { responseId: id, usage: new Usage(usage), output };
        }
      }
      throw new AppError('MODEL_TRUNCATED', '模型连接提前中断，可保留现有进度后重试。', 502);
    },
  };
}

type Limits = {
  beforeRequest?: () => void;
  maxOutput?: number;
  maxCalls?: number;
  parallelReads?: ReadonlySet<string>;
  preview?: (text: string, tool?: { name: string; args: string }) => void;
};

function invalid(): never {
  throw new AppError('MODEL_PROTOCOL', '模型返回了无法处理的工具调用或消息。', 502);
}

function checkOutput(request: ModelRequest, output: protocol.StreamEventResponseCompleted['response']['output'],
  maxCalls: number, maxOutput: number, parallelReads?: ReadonlySet<string>) {
  const allowed = new Set(request.tools.filter(tool => tool.type === 'function').map(tool => tool.name));
  const ids = new Set<string>();
  let size = 0;
  let readsOnly = true;
  for (const item of output) {
    if (item.type === 'function_call') {
      if (!item.callId || ids.has(item.callId) || !allowed.has(item.name) || typeof item.arguments !== 'string' ||
          (item.status && item.status !== 'completed')) invalid();
      ids.add(item.callId);
      if (!parallelReads?.has(item.name)) readsOnly = false;
      size += item.name.length + item.arguments.length + item.callId.length;
    } else if (item.type === 'message') {
      for (const part of item.content) {
        if (part.type !== 'output_text') throw new AppError('MODEL_OUTPUT', '模型未完整生成可用回复。', 422);
        size += part.text.length;
      }
    } else if (item.type !== 'reasoning') invalid();
  }
  if (ids.size > 1 && output.some(item => item.type === 'function_call' && item.name === 'load_skill')) invalid();
  if (size > maxOutput) throw new OutputLimitError();
  if (ids.size > maxCalls) {
    if (!parallelReads?.size) throw new AppError('MODEL_OUTPUT', '模型工具调用过多。', 422);
    if (!readsOnly) throw new AppError('MODEL_OUTPUT', '读取世界与提交蓝图需要分别单独调用，请继续原任务重试。', 502);
    // Bound the whole response, including calls that receive a deferral instead of data.
    if (ids.size > 16) throw new AppError('MODEL_OUTPUT', '一次请求的资料片段过多，请继续原任务分批读取。', 502);
  }
  if (!size) invalid();
}

export class OutputLimitError extends AppError {
  constructor() { super('MODEL_OUTPUT', '模型回复过长。', 422); }
}

/** Validate the SDK's completed turn before Runner can dispatch any of its tools. */
function guardedModel(model: Model, { beforeRequest, maxOutput = 32_000, maxCalls = 4, parallelReads, preview }: Limits): Model {
  return streamingModel(async function* (request) {
    request.signal?.throwIfAborted();
    beforeRequest?.();
    const run = currentRun();
    if (run) {
      run.requests++;
      countUsage(inputUsage(request));
      logEvent('request', { instructions: request.systemInstructions,
        input: typeof request.input === 'string' ? request.input : request.input.filter(item => item.type !== 'reasoning'),
        tools: request.tools.map(tool => tool.type === 'function' ? { name: tool.name, parameters: tool.parameters } : { type: tool.type }) });
    }
    let text = '', name = '', args = '';
    try {
      for await (const event of model.getStreamedResponse(request)) {
        request.signal?.throwIfAborted();
        if (event.type === 'output_text_delta') {
          if (run && event.delta) run.firstOutputMs ??= Math.max(0,Date.now()-Date.parse(run.startedAt));
          text += event.delta;
          if (text.length > maxOutput) throw new OutputLimitError();
          preview?.(text);
        }
        // Preview only the beginning of a suggestion. The SDK assembles and executes the call.
        if (preview && event.type === 'model' && event.providerData?.rawModelEventSource === 'openai-chat-completions') {
          const frame = event.event as import('openai/resources/chat').ChatCompletionChunk;
          const call = frame.choices?.[0]?.delta?.tool_calls?.[0]?.function;
          if (call && args.length < 1024) {
            name += call.name ?? '';
            args += (call.arguments ?? '').slice(0, 1024);
            preview(text, { name, args });
          }
        }
        if (event.type === 'response_done') {
          if (run) {
            const output = event.response.output.filter(item => item.type !== 'reasoning');
            run.toolCalls += output.filter(item => item.type === 'function_call').length;
            const usage = event.response.usage;
            const details = Array.isArray(usage.inputTokensDetails) ? usage.inputTokensDetails[0] : usage.inputTokensDetails;
            const measured = measuredTokens(usage.inputTokens,usage.outputTokens,details?.cached_tokens || undefined);
            countUsage({completed:1,toolCalls:output.filter(item=>item.type==='function_call').length,...measured});
            run.firstOutputMs ??= Math.max(0,Date.now()-Date.parse(run.startedAt));
            logEvent('response', { output, usage: measured.measured ? usage : null });
          }
          checkOutput(request, event.response.output, maxCalls, maxOutput, parallelReads);
          for (const item of event.response.output) {
            if (item.type === 'function_call') preview?.(text, { name: item.name, args: item.arguments });
          }
        }
        yield event;
      }
    } catch (error) {
      if (run && (text || args)) logEvent('partial', { text, tool: name, argumentPreview: args });
      throw error;
    }
  });
}

export type TaskAgent = Pick<AgentOptions<TaskContext>, 'name' | 'instructions' | 'tools' | 'toolUseBehavior'> & Limits & { model: Model; context: TaskContext };

export async function runAgent(options: TaskAgent, input: string | AgentInputItem[], maxTurns: number,
  signal?: AbortSignal, onText?: (text: string) => void) {
  return recordAgentRun(options.name, signal, () => executeAgent(options, input, maxTurns, signal, onText));
}

async function executeAgent(options: TaskAgent, input: string | AgentInputItem[], maxTurns: number,
  signal?: AbortSignal, onText?: (text: string) => void) {
  const { name, instructions, model, tools, toolUseBehavior } = options;
  const agent = new Agent<TaskContext>({ name, instructions, tools, toolUseBehavior, model: guardedModel(model, options) });
  const lifetime = new AbortController();
  try {
    const result = await runner.run(agent, input, {
      stream: true, maxTurns, context: options.context, signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
    });
    const receive = (async () => {
      try {
        for await (const event of result) {
          if (event.type === 'run_item_stream_event' && event.name === 'tool_output') logEvent('tool_result', event.item.rawItem);
          if (event.type === 'raw_model_stream_event' && event.data.type === 'output_text_delta') onText?.(event.data.delta);
        }
      } catch (error) { lifetime.abort(); throw error; }
    })();
    const [streamed, outcome] = await Promise.allSettled([receive, result.completed]);
    if (result.failureStage) logEvent('failure_stage', result.failureStage);
    if (streamed.status === 'rejected') throw streamed.reason;
    if (outcome.status === 'rejected') throw outcome.reason;
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    if (signal?.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (error instanceof ToolCallError && error.error instanceof AppError) throw error.error;
    throw error;
  } finally {
    lifetime.abort();
  }
}

export async function runTextAgent(model: Model, name: string, instructions: string, input: string,
  signal?: AbortSignal, beforeRequest?: () => void, maxOutput?: number) {
  return (await runAgent({ ...taskTools({ mode: 'text' }, []), name, instructions, model, beforeRequest, maxOutput, maxCalls: 0 }, input, 1, signal)).finalOutput ?? '';
}
