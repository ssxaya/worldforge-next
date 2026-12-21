export type Features = Record<string,Record<string,string|boolean>>;
export type PromptFile = { formatVersion:1; revision:number; features:Features };
export type PromptState = {
  active?:PromptFile; defaults:Features; previous?:Features; token:string; version?:string; problem?:string;
  shared:Record<string,string[]>;
};
export type PromptChange = { token:string; changes:Features };
export const maxPromptBytes=1_000_000;

// JSON.parse discards earlier duplicate properties, including escaped spellings of the same key.
export function parseUnique(text:string):unknown {
  const stack:Set<string>[]=[];
  for(const m of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)){
    const token=m[0];
    if(token==='{') stack.push(new Set());
    else if(token==='}') stack.pop();
    else if(token.endsWith(':')){
      const key=JSON.parse(token.slice(0,-1)) as string;
      if(stack.at(-1)?.has(key)) throw new Error('配置包含重复键。');
      stack.at(-1)?.add(key);
    }
  }
  return JSON.parse(text);
}
export function parameters(text:string) {
  return [...text.matchAll(/\{\{([a-zA-Z]\w*)\}\}/g)].map(m=>m[1]!).sort();
}
