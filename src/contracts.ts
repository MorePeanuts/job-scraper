export type Fields = Record<string, string>;
export type Rule = Record<string, unknown>;
export type Ask = (prompt: string) => Promise<unknown>; // JSON object or array
export interface CrawlInput {
  company: string;
  url: string;
  rule?: Rule;
  ask?: Ask;
  log: (message: string) => void;
}
export interface RawJob {
  id?: string;
  title: string;
  url: string;
  text: string;
  fields?: Fields; // 中文表头, 已知信息
}
export interface CrawlResult {
  jobs: RawJob[];
  complete: boolean;
  rule: Rule;
  warning?: string;
}
export interface Research {
  fields: Fields;
  logoUrl?: string;
  sources: string[]; // 招聘入口
  evidence: string[]; // 证据 URL 或文字
}
// src/ai/index.ts exports:
// const ask: Ask
// function aiStatus(): {configured: boolean, provider: string, model:string}
// async function research(name:string, fields:Fields, log:(message:string)=>void): Promise<Research>
// async function enrich(company:string, jobs:RawJob[], log:(message:string)=>void): Promise<Fields[]> // 同序，返回包含原值的完整岗位中文字段
// src/catalog.ts exports const categories: Record<string,string[]> ; const enums: Record<string,string[]> (工作类型,学历,类型,行业,规模,标签)
