import { ArrowLeft, ArrowRight } from "lucide-react"
import type { CreationQuestion } from "../../../contracts/creation-chat"
import { Button } from "./ui/button"
import { Card, CardContent, CardHeader } from "./ui/card"
import { Textarea } from "./ui/textarea"

export type QuestionAnswers = { index: number; responses: Record<number, string>; submitted?: boolean }
const initial: QuestionAnswers = { index: 0, responses: {} }

export function QuestionCard({ questions, saved = initial, change, send, disabled }: {
  questions: CreationQuestion[]; saved?: QuestionAnswers; change(value: QuestionAnswers): void
  send(message: string): void; disabled: boolean
}) {
  const { index, responses } = saved
  const question = questions[index]
  const answer = responses[index] ?? ""
  if (!question || saved.submitted) return null
  const choose = (value: string) => change({ ...saved, responses: { ...responses, [index]: value } })
  const last = index === questions.length - 1
  const message = questions.flatMap((item, i) => responses[i]?.trim() ? [`${item.title}\n${responses[i]!.trim()}`] : []).join("\n\n")
  return <Card size="sm" className="question-card" aria-label="构思询问">
    <CardHeader className="question-head">
      <h3>{question.title}</h3>
      <div className="question-pager">
        <span aria-live="polite">{index + 1}/{questions.length}</span>
        <Button variant="ghost" size="icon-xs" aria-label="上一题" disabled={disabled || !index} onClick={() => change({ ...saved, index: index - 1 })}><ArrowLeft /></Button>
        <Button variant="ghost" size="icon-xs" aria-label="向后翻题" disabled={disabled || last} onClick={() => change({ ...saved, index: index + 1 })}><ArrowRight /></Button>
      </div>
    </CardHeader>
    <CardContent className="question-content">
      {question.description && <p>{question.description}</p>}
      {question.options.length > 0 && <div aria-label="建议回答" className="question-options">
        {question.options.map((option, i) => <Button type="button" key={i} variant="ghost" size="sm" aria-pressed={answer === option} disabled={disabled} onClick={() => choose(option)}>{option}</Button>)}
      </div>}
      <Textarea aria-label="自主回答" placeholder="自主回答" value={answer} maxLength={420} disabled={disabled} onChange={event => choose(event.target.value)} />
      {message.length > 3900 && <p role="status">答案合计过长，请缩短部分回答再提交。</p>}
      <div className="question-pager">
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => change({ ...saved, submitted: true })}>暂缓</Button>
        {last
          ? <Button size="sm" disabled={disabled || !message || message.length > 3900} onClick={() => send(message)}>提交回答</Button>
          : <Button size="sm" disabled={disabled} onClick={() => change({ ...saved, index: index + 1 })}>下一题</Button>}
      </div>
    </CardContent>
  </Card>
}
