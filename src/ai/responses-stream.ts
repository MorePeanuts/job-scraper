import { createParser } from "eventsource-parser";

export class ResponseStreamError extends Error {}

// New API can forward a terminal response with no output and only text deltas.
// Never accept a partial stream just because its prefix happens to be valid JSON.
export async function readResponsesStream(body: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  const limit = 8 * 1024 * 1024;
  let text = "";
  let result: unknown;
  const parser = createParser({
    maxBufferSize: limit,
    onEvent({ event, data }) {
      if (result || data === "[DONE]") return;
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        throw new ResponseStreamError("网关返回了无效的流式数据");
      }
      const type = frame?.type ?? event;
      const response = frame?.response;
      if (type === "response.incomplete" || response?.status === "incomplete")
        throw new ResponseStreamError("AI 输出被截断");
      if (
        type === "error" ||
        type === "response.failed" ||
        frame?.error ||
        response?.error ||
        response?.status === "failed"
      )
        throw new ResponseStreamError(
          "网关在流式响应中返回错误，请检查中转日志",
        );
      if (
        type === "response.output_text.delta" &&
        typeof frame.delta === "string"
      ) {
        text += frame.delta;
        if (text.length > limit) throw new ResponseStreamError("AI 输出过长");
      }
      if (type === "response.completed" || type === "response.done") {
        if (response?.status && response.status !== "completed")
          throw new ResponseStreamError("AI 请求未正常完成");
        result =
          response?.output_text ||
          response?.output?.some(
            (item: { type: string }) => item.type === "message",
          )
            ? response
            : { output_text: text };
      }
    },
  });
  for await (const chunk of body) {
    parser.feed(decoder.decode(chunk, { stream: true }));
    if (result) return result;
  }
  throw new ResponseStreamError("网关流式响应中断，未收到完成事件");
}
