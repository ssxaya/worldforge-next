import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime, type ThreadMessageLike } from '@assistant-ui/react';
import type { AgentTask } from '../../../contracts/collaboration.ts';

const convert = (message: ThreadMessageLike) => message;
const readOnly = () => Promise.resolve();

function ChatMessage({ assistant = false }: { assistant?: boolean }) {
  return <MessagePrimitive.Root className={assistant ? 'chat-message assistant-message' : 'chat-message user-message'}>
    <strong>{assistant ? 'AI' : '你'}</strong><div className="live-notes"><MessagePrimitive.Parts /></div>
  </MessagePrimitive.Root>;
}

function ChatReply() { return <ChatMessage assistant />; }

export default function ChatTranscript({ tasks }: { tasks: AgentTask[] }) {
  const messages: ThreadMessageLike[] = tasks.flatMap(task => {
    const query = task.worldAgent?.executor === 'agents-sdk-v1' ? task.worldAgent : undefined;
    const conversation = query ? { prompt: query.request.prompt, reply: query.reply } : task.conversation;
    if (!conversation) return [];
    const reply = conversation.reply?.message ?? (query ? task.partialReply : undefined);
    return [
      { id: task.id, role: 'user' as const, content: conversation.prompt },
      ...(reply ? [{ id: task.id + '-reply', role: 'assistant' as const, content: reply }] : []),
    ];
  });
  const runtime = useExternalStoreRuntime({ messages, convertMessage: convert, onNew: readOnly });
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root><ThreadPrimitive.Viewport>
      <ThreadPrimitive.Messages components={{ UserMessage: ChatMessage, AssistantMessage: ChatReply }} />
    </ThreadPrimitive.Viewport></ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}
