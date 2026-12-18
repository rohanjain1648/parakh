import { trace, SpanStatusCode, type Span } from "@opentelemetry/api";

/**
 * Future AGI tracing (traceAI). Enabled only when FI_API_KEY and FI_SECRET_KEY
 * are set. Every pipeline step is a span with an fi.span.kind, the OpenAI SDK
 * calls are auto-instrumented as LLM spans, and Omega agent events are mirrored
 * as AGENT/TOOL spans, so one screening run is one readable trace.
 */

export type SpanKind = "AGENT" | "CHAIN" | "TOOL" | "LLM" | "GUARDRAIL" | "EVALUATOR";

let enabled = false;
let shutdownFn: () => Promise<void> = async () => {};

export async function initTracing(env: Record<string, string | undefined> = process.env): Promise<{ enabled: boolean; shutdown: () => Promise<void> }> {
  if (!env.FI_API_KEY || !env.FI_SECRET_KEY) return { enabled: false, shutdown: shutdownFn };
  const { register, ProjectType } = await import("@traceai/fi-core");
  const { OpenAIInstrumentation } = await import("@traceai/openai");
  const openaiModule = await import("openai");
  const provider = register({
    projectName: env.FI_PROJECT_NAME || "parakh-screening",
    projectType: ProjectType.OBSERVE,
    sessionName: `parakh-${new Date().toISOString().slice(0, 10)}`,
    setGlobalTracerProvider: true
  });
  const instrumentation = new OpenAIInstrumentation();
  instrumentation.setTracerProvider(provider);
  instrumentation.manuallyInstrument(openaiModule.default as never);
  enabled = true;
  shutdownFn = async () => {
    await provider.shutdown();
  };
  return { enabled, shutdown: shutdownFn };
}

export function tracingEnabled(): boolean {
  return enabled;
}

const tracer = () => trace.getTracer("parakh");

function asValue(v: unknown): string {
  if (typeof v === "string") return v.slice(0, 8000);
  try {
    return JSON.stringify(v).slice(0, 8000);
  } catch {
    return String(v);
  }
}

/** Run fn inside a span. Input/output are recorded as input.value / output.value. */
export async function withSpan<T>(
  name: string,
  kind: SpanKind,
  input: unknown,
  fn: (span: Span) => Promise<T>,
  attributes: Record<string, string | number | boolean> = {}
): Promise<T> {
  return tracer().startActiveSpan(name, async (span) => {
    span.setAttribute("fi.span.kind", kind);
    span.setAttribute("input.value", asValue(input));
    for (const [k, v] of Object.entries(attributes)) span.setAttribute(k, v);
    try {
      const out = await fn(span);
      span.setAttribute("output.value", asValue(out));
      span.setStatus({ code: SpanStatusCode.OK });
      return out;
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}
