import { skills as builtins, taskSkills } from './agent-skills.ts';
import { taskTools, type ToolFactory } from './agent-tools.ts';
import { MaxTurnsExceededError, ModelBehaviorError, type Model, tool, type AgentInputItem } from '@openai/agents-core';
import { readsPerTurn, type SpaceReading } from './space-reading.ts';
import { z } from 'zod';
import type { CreationReply } from '../../contracts/creation-chat.ts';
import { AppError } from '../core/errors.ts';
import { runAgent, type TaskAgent } from './agent-runtime.ts';
import { batchInstructions, proposalParameters, type CreationBatches } from './creation-batches.ts';
import { modelReplySchema } from './collaboration-schema.ts';

function leadingSuggestionMessage(args: string) {
  // Match whole JSON string characters only, even when a chunk ends inside an escape.
  const match = /^\s*\{\s*"message"\s*:\s*"((?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/u.exec(args.slice(0, 1024));
  return match ? JSON.parse(`"${match[1]}"`) as string : undefined;
}

type CreationScope = {
  worldId: string; taskId: string; sessionId: string;
  saved?: { name: string; version: number }[];
  save?: (skill: { name: string; version: number }) => void;
};

export async function askCreationAgent<Context>(adapter: Model, scope: CreationScope, system: string, input: AgentInputItem[],
  signal: AbortSignal, read: () => Context | Promise<Context>, validate: (reply: CreationReply, context: Context, partial?:boolean) => void,
  phased: boolean, checkAccess: () => void, preview?: (text: string) => void, reading?: SpaceReading, batches?:CreationBatches) {
  let context: Context | undefined, validated: CreationReply | undefined, interrupted: unknown;
  let correction = false;
  let correcting = false;
  function verify() {
    try { checkAccess(); }
    catch (error) { interrupted = error; throw error; }
  }
  function feedback(error: unknown) {
    if (interrupted) throw interrupted;
    if (error instanceof AppError) throw error;
    const reason = error instanceof Error && !(error instanceof z.ZodError || error instanceof SyntaxError)
      ? error.message : '模型返回的蓝图格式无效。';
    if ((correction || batches?.repairSpent) && batches?.count && context) {
      verify();
      validated = batches.review((reply,partial)=>validate(reply,context!,partial));
      return '已保留可审阅的部分，等待用户确认。';
    }
    if (!phased || correction) {
      interrupted = new AppError('MODEL_OUTPUT', reason, batches?.count ? 502 : 422);
      throw interrupted;
    }
    correction = true;
    correcting = true;
    return reason === 'Invalid JSON input for tool' ? '工具参数不是有效 JSON，请修正语法并重新提交。' : reason;
  }

  const skills = taskSkills('creation', Boolean(reading), scope.saved, name => {
    verify();
    scope.save?.({ name, version: builtins[name].version });
  });
  const readInstructions = reading
    ? '\n单独调用 read_world。每轮可同时调用最多 '+readsPerTurn+' 次资料检索或阅读工具，read_file 每次最多 6000 字符。分轮读取其余片段。单独调用 suggest_blueprint。'
    : '';
  const saved = batches?.count ? [tool({
    name:'read_saved_proposal',
    description:'Read a previously saved candidate by zero-based index in savedProposal or a blueprint slice by character offset. Call read_world first.',
    parameters:z.object({section:z.enum(['entries','relations','blueprint']),index:z.int().min(0).max(64000)}),
    execute({section,index}) {
      verify();
      if (!context) throw new Error('请先读取世界。');
      return batches.savedPart(section,index);
    },
  })] : [];
  const parameters = proposalParameters(phased);
  const sdkParameters = {...parameters,additionalProperties:true as const};
  const creationTools: ToolFactory = () => [...saved, tool({ name: 'read_world', description: 'Read the authorized current blueprint and exact excerpts explicitly attached by the user.',
      parameters: z.object({}).strict(), errorFunction: (_run, error) => feedback(error),
      async execute() {
        verify();
        batches?.stage('正在读取草案和授权资料');
        try { context ??= await read(); }
        catch (error) { interrupted = error; throw error; }
        return JSON.stringify(batches?.summary ? {...context,savedProposal:batches.summary} : context);
      },
    }), { ...tool({ name: 'suggest_blueprint', description: 'Return the short user-facing message as the first JSON property, followed by any proposed blueprint, Wiki entries, fields, relations and questions for validation.',
      // The SDK's non-strict overload requires true. Expose the closed schema on the resulting tool.
      strict:false, parameters:sdkParameters,
      errorFunction: (_run, error) => feedback(error),
      execute(input) {
        verify();
        if (!context) throw new Error('请先读取当前世界，再提交蓝图。');
        if (batches) {
          batches.stage('正在校验条目、关系和原文依据');
          const result = batches.submit(input,(candidate,partial)=>validate(candidate,context!,partial));
          if (!result.reply) { correction = false; return result.feedback; }
          validated = result.reply;
          return '建议已通过格式与出处校验。';
        }
        const reply = modelReplySchema.parse(input);
        validate(reply, context);
        validated = reply;
        return '建议已通过格式与出处校验。';
      },
    }), parameters }];
  const agent: TaskAgent = {
    name: 'WorldForge Creation', instructions: () => system + '\n' + skills.instructions + (batches ? '\n'+batchInstructions : '') + readInstructions,
    model: adapter, maxOutput: 85_000, maxCalls: 1,
    beforeRequest: () => {
      if (batches?.repairSpent) throw new AppError('MODEL_OUTPUT','正文补写已结束，请审阅。',502);
      if (reading) reading.beginTurn(); else verify();
      if (context) batches?.beginRepair();
      preview?.('');
      batches?.stage(correcting ? '正在自动纠正候选结构' : context ? '正在生成世界结构' : '正在准备读取草案和资料');
      correcting = false;
    },
    preview: preview && ((text, tool) => {
      const message = tool?.name === 'suggest_blueprint' ? leadingSuggestionMessage(tool.args) : undefined;
      if (message || text) preview(message || text);
    }),
    toolUseBehavior: () => validated
      ? { isFinalOutput: true, isInterrupted: undefined, finalOutput: validated.message } : { isFinalOutput: false, isInterrupted: undefined },
    ...taskTools({ mode: 'creation', worldId: scope.worldId, taskId: scope.taskId, sessionId: scope.sessionId }, [...(reading ? [() => reading.tools()] : []), creationTools, skills.tools], skills.loaded),
  };
  try {
    let result = await runAgent(agent, input, batches ? 30 : reading ? 20 : 5, signal);
    if (phased && !validated && !correction && !batches?.repairSpent) {
      correction = true;
      result = await runAgent(agent, [...result.history, { role: 'user', content: '请用 suggest_blueprint 返回这一轮的草案成果。' }], 3, signal);
    }
    if (validated) return validated;
    if (context && batches?.count) {
      verify();
      return batches.review((reply,partial)=>validate(reply,context!,partial));
    }
    if (phased) throw new AppError('MODEL_OUTPUT', '请用 suggest_blueprint 返回这一轮的草案成果。', 422);
    return modelReplySchema.parse({ message: result.finalOutput });
  } catch (error) {
    if (interrupted) throw interrupted;
    if (batches?.count && (error instanceof MaxTurnsExceededError || error instanceof ModelBehaviorError ||
        error instanceof AppError && error.code==='MODEL_OUTPUT')) {
      throw new AppError('MODEL_OUTPUT','已保存 '+batches.count+' 个条目，请继续原任务补齐其余内容。',502);
    }
    if (signal.aborted) throw new AppError('MODEL_ABORTED', '模型请求已停止。', 502);
    if (error instanceof ModelBehaviorError || error instanceof MaxTurnsExceededError) throw new AppError('MODEL_OUTPUT', '模型未能返回有效的草案建议。', 422);
    throw error;
  }
}
