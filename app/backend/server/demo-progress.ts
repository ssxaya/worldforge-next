export type DemoPhase = 'preview' | 'approval' | 'finish' | 'done';

export const demoPreview = (prompt: string) => `已收到「${prompt}」。\n\n这是本机演示回复，没有调用真实模型，也没有修改世界资料。第一步已完成，执行进度已保存。\n\n可以现在关闭并重新启动服务，再点击任务卡片上的“继续”，检验任务接续。`;
export const demoCompletion = (prompt: string) => demoPreview(prompt) + '\n\n任务已从保存的位置继续并完成。你的输入和这段回复已保存在本机；刷新后仍可查看。';

export function demoChunkEnd(text: string, end: number) {
  const code = text.codePointAt(end - 1);
  return code !== undefined && code > 0xffff ? end + 1 : end;
}

/** An old chunk could have ended between the two UTF-16 units of an emoji. */
export function repairLegacyDemoPrefix(target: string, reply: string, chunkSize: number) {
  if (target.startsWith(reply)) return reply;
  if (reply.endsWith('\ufffd') && reply.length % chunkSize === 0 &&
      demoChunkEnd(target, reply.length) === reply.length + 1 && target.startsWith(reply.slice(0, -1))) return reply.slice(0, -1);
  return undefined;
}
