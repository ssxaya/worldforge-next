import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { WikiProposal } from './world-agent.ts';

export interface WikiChange {
  id: string; start: number; end: number; original: string; replacement: string;
  reason: string; basis: WikiProposal['basis']; evidence: number[];
}
export type Decision = 'accept' | 'reject';
export function selectedChanges(changes: WikiChange[], choices: Record<string, Decision>) {
  return changes.filter(item => choices[item.id] === 'accept');
}

const parser = unified().use(remarkParse).use(remarkGfm);
type Node = { type: string; value?: string; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } };
const invalid = () => new Error('无法安全定位。请重新选取同一段普通文字，避开链接、代码、表格和格式标记。');
function literalNodes(tree: Node, text: string) {
  const nodes: { start: number; end: number; node: Node }[] = [];
  function visit(node: Node) {
    if (['table','link','linkReference','image','html','definition','code','inlineCode'].includes(node.type)) return;
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (node.type === 'text' && start !== undefined && end !== undefined && text.slice(start, end) === node.value)
      nodes.push({ start, end, node });
    node.children?.forEach(visit);
  }
  visit(tree);
  return nodes;
}
const shape = (tree: Node) => JSON.stringify(tree, (key, value) => key === 'position' ? undefined : value);
const links = (text: string) => [...text.matchAll(/\[\[[^\n]*?\]\]/g)];
const crosses = (text: string, at: number) => /[\uD800-\uDBFF]/.test(text.charAt(at - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(at));

// UTF-16 offsets apply to the stored Markdown, never the rendered DOM or model-supplied indices.
export function reviseText(text: string, changes: WikiChange[]) {
  if (!changes.length) return text;
  if (changes.length > 20 || new Set(changes.map(c => c.id)).size !== changes.length ||
    changes.reduce((n,c) => n + c.replacement.length, 0) > 4000) throw invalid();
  const tree = parser.parse(text);
  const nodes = literalNodes(tree, text);
  const wiki = links(text);
  let output = text, next = text.length + 1;
  for (const c of [...changes].sort((a,b) => b.start - a.start)) {
    const { start, end, original, replacement } = c;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > text.length ||
        end > next || start === next || original !== text.slice(start, end) || original === replacement ||
        /[\r\n]/.test(original + replacement) || /[\uD800-\uDFFF]/u.test(replacement) || crosses(text, start) || crosses(text, end) ||
        wiki.some(m => start < m.index! + m[0].length && end > m.index!)) throw invalid();
    const span = nodes.find(n => n.start <= start && end <= n.end);
    if (!span || !span.node.value) throw invalid();
    if (start === end && wiki.some(m => start === m.index && start === span.start ||
      start === m.index! + m[0].length && start === span.end)) throw invalid();
    const value = span.node.value;
    span.node.value = value.slice(0, start - span.start) + replacement + value.slice(end - span.start);
    output = output.slice(0, start) + replacement + output.slice(end);
    next = start;
  }
  // Parsing again catches newly formed formatting, structural deletions and escaped text.
  if (shape(tree) !== shape(parser.parse(output)) || JSON.stringify(links(output).map(m => m[0])) !== JSON.stringify(wiki.map(m => m[0]))) throw invalid();
  return output;
}
