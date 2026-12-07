import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { AppError } from '../core/errors.ts';
import { demoChunkEnd, demoCompletion, demoPreview } from './demo-progress.ts';
import { Store } from './store.ts';

export class DemoTasks {
  private active = new Map<string, Promise<void>>();
  private controller = new AbortController();

  constructor(private store: Store, private tickMs = 30) { store.interruptDemoTasks(); }

  start(prompt: string) {
    const id = randomUUID();
    this.store.createTask(id, prompt);
    this.launch(id);
    return id;
  }

  resume(id: string) {
    const task = this.store.task(id);
    if (task.status === 'completed') return;
    if (this.active.has(id)) throw new AppError('TASK_RUNNING', '任务正在执行。', 409);
    const phase = this.store.demoPhase(id);
    this.store.setTask(id, 'running', '正在读取已保存进度', null, phase === 'approval' ? 'finish' : phase);
    this.launch(id);
  }

  private launch(id: string) {
    const run = Promise.resolve().then(() => this.run(id)).finally(() => { this.active.delete(id); });
    this.active.set(id, run);
  }

  private async run(id: string) {
    const task = this.store.task(id);
    const finish = this.store.demoPhase(id) === 'finish';
    try {
      this.controller.signal.throwIfAborted();
      const target = finish ? demoCompletion(task.prompt) : demoPreview(task.prompt);
      const previous = this.store.reply(id);
      if (!target.startsWith(previous)) throw new Error('演示回复与保存的进度不一致。');
      this.store.setTask(id, 'running', finish ? '3 / 3 · 接续原任务并完成' : '1 / 3 · 保存输入并生成演示回复');
      for (let length = previous.length; length < target.length;) {
        this.controller.signal.throwIfAborted();
        length = demoChunkEnd(target, Math.min(target.length, length + 6));
        this.store.saveReply(id, target.slice(0, length));
        if (length < target.length) await delay(this.tickMs, undefined, { signal: this.controller.signal });
      }
      this.store.setTask(id, finish ? 'completed' : 'waiting', finish ? '3 / 3 · 演示任务已完成' : '2 / 3 · 已保存进度，等待继续', null, finish ? 'done' : 'approval');
    } catch (error) {
      if (this.controller.signal.aborted) this.store.setTask(id, 'interrupted', '服务已关闭，请点击继续');
      else this.store.setTask(id, 'failed', '执行失败，可重试继续', error instanceof Error ? error.message : '执行失败');
    }
  }

  async stop() {
    this.controller.abort();
    await Promise.allSettled(this.active.values());
  }
}
