import { Agent, MaxTurnsExceededError, ModelBehaviorError, Runner, tool, type AgentInputItem } from '@openai/agents-core';
import { z } from 'zod';
import type { CreationReply } from '../../contracts/creation-chat.ts';
import type { ModelAdapter, ModelRequest } from '../../contracts/demo.ts';
import { AppError } from '../core/errors.ts';
import { AgentsModel } from './agents-model.ts';
import { modelReplySchema } from './collaboration-schema.ts';

const runner = new Runner({ tracingDisabled: true, traceIncludeSensitiveData: false });

function leadingSuggestionMessage(args: string) {
  // Match whole JSON string characters only, even when a chunk ends inside an escape.
  const match = /^\s*\{\s*"message"\s*:\s*"((?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/u.exec(args.slice(0, 1024));
  return match ? JSON.parse(`"${match[1]}"`) as string : undefined;
}

export async function askCreationAgent<Context>(adapter: ModelAdapter, system: string, history: ModelRequest['messages'],
  signal: AbortSignal, read: () => Context | Promise<Context>, validate: (reply: CreationReply, context: Context) => void,
  phased: boolean, checkAccess: () => void, preview?: (text: string) => void) {
  let context: Context | undefined, validated: CreationReply | undefined, interrupted: unknown;
  let correction = false;
  function verify() {
    try { checkAccess(); }
    catch (error) { interrupted = error; throw error; }
  }
  function feedback(error: unknown) {
    if (interrupted) throw interrupted;
    if (error instanceof AppError) throw error;
    const reason = error instanceof Error && !(error instanceof z.ZodError || error instanceof SyntaxError)
      ? error.message : '模型返回的蓝图格式无效。';
    if (!phased || correction) {
      interrupted = new AppError('MODEL_OUTPUT', reason, 422);
      throw interrupted;
    }
    correction = true;
    return reason;
  }

  const agent = new Agent({
    name: 'WorldForge Creation', instructions: system,
    model: new AgentsModel(adapter, () => { verify(); preview?.(''); }, 85_000, 1, preview && ((text, tool) => {
      const message = tool?.name === 'suggest_blueprint' ? leadingSuggestionMessage(tool.args) : undefined;
      if (message || text) preview(message || text);
    })),
    toolUseBehavior: () => validated
      ? { isFinalOutput: true, isInterrupted: undefined, finalOutput: validated.message } : { isFinalOutput: false, isInterrupted: undefined },
    tools: [tool({ name: 'read_world', description: 'Read the authorized current blueprint and exact excerpts explicitly attached by the user.',
      parameters: z.object({}).strict(), errorFunction: (_run, error) => feedback(error),
      async execute() {
        verify();
        try { context ??= await read(); }
        catch (error) { interrupted = error; throw error; }
        return JSON.stringify(context);
      },
    }), tool({ name: 'suggest_blueprint', description: 'Return the short user-facing message as the first JSON property, followed by any proposed blueprint, Wiki entries, fields, relations and questions for validation.',
      parameters: modelReplySchema,
      errorFunction: (_run, error) => feedback(error),
      execute(input) {
        verify();
        if (!context) throw new Error('请先读取当前世界，再提交蓝图。');
        const reply = modelReplySchema.parse(input);
        validate(reply, context);
        validated = reply;
        return '建议已通过格式与出处校验。';
      },
    })],
  });
  const input = history.flatMap<AgentInputItem>(message => {
    if (message.role === 'user') return [{ role: 'user', content: message.content }];
    if (message.role === 'assistant') return [{ role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: message.content }] }];
    return [];
  });
  try {
    let result = await runner.run(agent, input, { signal, maxTurns: 5 });
    if (phased && !validated && !correction) {
      correction = true;
      result = await runner.run(agent, [...result.history, { role: 'user', content: '请用 suggest_blueprint 返回这一轮的草案成果。' }], { signal, maxTurns: 3 });
    }
    if (validated) return validated;
    if (phased) throw new AppError('MODEL_OUTPUT', '请用 suggest_blueprint 返回这一轮的草案成果。', 422);
    return modelReplySchema.parse({ message: result.finalOutput });
  } catch (error) {
    if (interrupted) throw interrupted;
    if (signal.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (error instanceof ModelBehaviorError || error instanceof MaxTurnsExceededError) throw new AppError('MODEL_OUTPUT', '模型未能返回有效的草案建议。', 422);
    throw error;
  }
}
