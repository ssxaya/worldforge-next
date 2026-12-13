import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Ellipsis, MessageSquareReply } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from './ui/button.tsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu.tsx';

function CopyText({ label, value }: { label: string; value: () => string }) {
  const [feedback, setFeedback] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value());
      setFeedback('copied');
    } catch { setFeedback('failed'); }
  }
  return <>
    <Button type="button" size="xs" variant="ghost" aria-label={label} onClick={() => void copy()}>
      {feedback === 'copied' ? <Check /> : <Copy />}{feedback === 'copied' ? '已复制' : label}
    </Button>
    <span role="status" className={feedback === 'failed' ? 'chat-copy-error' : 'sr-only'}>
      {feedback === 'failed' ? '复制失败，请选中文字手动复制。' : feedback === 'copied' ? '已复制' : ''}
    </span>
  </>;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null);
  return <div className="chat-code">
    <CopyText label="复制代码" value={() => block.current?.textContent ?? ''} />
    <pre ref={block} tabIndex={0}>{children}</pre>
  </div>;
}

const components: Components = {
  img: ({ alt }) => <span>〔图片 · {alt || '未命名'}〕</span>,
  a: ({ href, children }) => href && /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  pre: CodeBlock,
  table: ({ children }) => <div className="chat-table" tabIndex={0}><table>{children}</table></div>,
};
const plugins = [remarkGfm];

export const ReplyText = memo(function ReplyText({ text }: { text: string }) {
  return <div className="chat-markdown"><ReactMarkdown skipHtml components={components} remarkPlugins={plugins}>{text}</ReactMarkdown></div>;
});

export function ReplyActions({ text, followUp }: { text: string; followUp?: (text: string) => void }) {
  const selected = useRef(false);
  return <>
    <CopyText label="复制回复" value={() => text} />
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-xs" variant="ghost" aria-label="更多回复操作"><Ellipsis /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => {
        if (selected.current) {
          event.preventDefault();
          selected.current = false;
          followUp?.(text);
        }
      }}>
        <DropdownMenuItem disabled={!followUp} onSelect={() => { selected.current = true; }}>
          <MessageSquareReply />继续追问
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </>;
}
