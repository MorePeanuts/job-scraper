import type { Effort } from "./model-options.js";
import type { Fields } from "./contracts.js";
export type Status = "pending" | "running" | "success" | "partial" | "failed";
export interface Company {
  id: number;
  name: string;
  fields: Fields;
  sources: string[];
  evidence: string[];
  issues: string[];
  enabled: boolean;
  updatedAt: string;
  jobCount: number;
  hasLogo: boolean;
  status: Status;
}
export interface Job {
  id: number;
  companyId: number;
  fields: Fields;
  issues: string[];
  active: boolean;
  firstSeen: string;
  lastSeen: string;
  source: string;
  raw: string;
}
export interface RuleCheck {
  version: number | null;
  activeVersion: number | null;
  trials: { id: number; code: string; report: string; count: number; published: boolean; passed: boolean }[];
  url: string;
  kind: string;
  code: string | null;
  complete: boolean;
  count: number;
  warning: string | null;
  previousCode: string | null;
  detail: string | null;
  next: string | null;
}
export interface Task {
  id: number;
  companyId: number;
  name: string;
  status: Status;
  logs: string[];
  jobCount: number;
  error: string;
  updatedAt: string;
}
export interface Batch {
  id: number;
  kind: "import" | "manual" | "daily" | "retry" | "maintenance";
  createdAt: string;
  total: number;
  pending: number;
  running: number;
  success: number;
  partial: number;
  failed: number;
  jobCount: number;
}
export interface Overview {
  companies: number;
  enabled: number;
  adapted: number;
  jobs: number;
  newToday: number;
  reviewJobs: number;
  reviewCompanies: number;
  batches: Batch[];
  schedule: Schedule;
  ai: { configured: boolean; provider: string; model: string };
  trend: { date: string; count: number }[]; // 近7日新增
}
export interface Schedule {
  enabled: boolean;
  time: string;
  lastDate: string | null;
}
export interface Catalog {
  companyHeaders: string[];
  jobHeaders: string[];
  enums: Record<string, string[]>;
  categories: Record<string, string[]>;
}
export interface Page<T> {
  items: T[];
  total: number;
}
// Base /api; HTTP Basic (浏览器原生弹窗，无需登录页); 错误 {message:string}
// GET /overview /catalog -> Overview, Catalog
// GET /companies /jobs /batches /batches/:id/tasks -> Page<T> ?page=1&size=20&q=关键词
// jobs/companies 额外可选 batchId, review=1, jobs: companyId, active=1或0(默认全部), type=工作类型, category=一级分类, since=YYYY-MM-DD(首次发现起)
// GET /batches/:id -> Batch
// GET /companies/:id -> Company, GET /companies/:id/logo -> 图片
// PATCH /companies/:id {fields?,sources?,enabled?} -> Company (fields 部分合并，支持改名，公司全称为 name)
// POST /companies/:id/logo multipart file -> Company
// PATCH /jobs/:id {fields?} -> Job (公司名不可改，其余人工修改字段将锁定)
// POST /import multipart file (.xlsx/.csv) 或 JSON {text:string} 每行一个名称可跟逗号或tab分隔URL；首列企业名，后续列可填招聘入口。支持公司导入模板。
// GET /template.xlsx 下载名单模板
// POST /run {} 全部启用，或 {companyId:number} 单家重采(未成功适配的企业重做调研)，或 {batchId:number} 仅重试失败/部分完成
// POST /run 和 /import 返回 {batchId:number,total:number}
// PUT /schedule {enabled:boolean,time:'HH:mm'} -> Schedule (北京时间)
// GET /export/jobs.xlsx 或 /export/companies.xlsx 支持列表同样的筛选，额外 strict=1 排除待补全

export type Provider = "deepseek" | "responses";
export interface CrawlSettings {
  workers: number;
  maxJobs: number;
  maxPages: number;
  delayMs: number;
  browser: boolean;
}
export interface ProfileView {
  reasoningEffort: Effort;
  contextLength: number | null;
  baseUrl: string;
  model: string;
  search: boolean;
  hasKey: boolean;
  customKey: boolean;
}
export interface SettingsView {
  version: number;
  ai: {
    provider: Provider;
    deepseek: ProfileView;
    responses: ProfileView;
    timeoutMs: number;
    concurrency: number;
  };
  crawl: CrawlSettings;
  aiCustomized: boolean;
  crawlCustomized: boolean;
}
