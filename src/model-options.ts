export const efforts = [
  "auto",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type Effort = (typeof efforts)[number];
export const providerEfforts: Record<
  "deepseek" | "responses",
  readonly Effort[]
> = {
  deepseek: ["none", "low", "high", "max", "auto"],
  responses: efforts,
};
export const minContext = 2048;
export const maxContext = 10_000_000;
