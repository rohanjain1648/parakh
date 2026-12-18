import OpenAI from "openai";
import { parseJsonLoose } from "./json.ts";
import { MockLLM } from "./mock.ts";

export type LlmTask = "extract_requirements" | "assess" | "verify_rejection" | "draft_message";

export interface LlmRequest {
  task: LlmTask;
  system: string;
  user: string;
  /** Structured form of the same input. Used only by the keyless mock provider. */
  input: unknown;
}

export interface LLM {
  /** e.g. "groq:llama-3.3-70b-versatile" or "mock". */
  name: string;
  completeJson(req: LlmRequest): Promise<unknown>;
}

interface ProviderSpec {
  baseURL: string;
  keyEnv: string;
  defaultModel: string;
  jsonMode: boolean;
}

export const PROVIDERS: Record<string, ProviderSpec> = {
  openai: { baseURL: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", defaultModel: "gpt-4o-mini", jsonMode: true },
  groq: { baseURL: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", defaultModel: "llama-3.3-70b-versatile", jsonMode: true },
  gemini: {
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyEnv: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    jsonMode: true
  },
  openrouter: { baseURL: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", defaultModel: "openai/gpt-4o-mini", jsonMode: true },
  anthropic: { baseURL: "https://api.anthropic.com/v1/", keyEnv: "ANTHROPIC_API_KEY", defaultModel: "claude-haiku-5-5", jsonMode: false }
};

class OpenAICompatibleLLM implements LLM {
  readonly name: string;
  private client: OpenAI;
  constructor(
    private provider: string,
    private spec: ProviderSpec,
    private model: string,
    apiKey: string
  ) {
    this.name = `${provider}:${model}`;
    this.client = new OpenAI({ apiKey, baseURL: spec.baseURL, maxRetries: 2, timeout: 60_000 });
  }

  async completeJson(req: LlmRequest): Promise<unknown> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      temperature: 0,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user }
      ],
      ...(this.spec.jsonMode ? { response_format: { type: "json_object" as const } } : {})
    });
    const text = response.choices[0]?.message?.content ?? "";
    return parseJsonLoose(text);
  }
}

export function createLLM(env: Record<string, string | undefined> = process.env): LLM {
  const provider = (env.LLM_PROVIDER || "mock").toLowerCase().trim();
  if (provider === "mock") return new MockLLM();
  const spec = PROVIDERS[provider];
  if (!spec) {
    throw new Error(`Unknown LLM_PROVIDER "${provider}". Use one of: mock, ${Object.keys(PROVIDERS).join(", ")}`);
  }
  const key = env[spec.keyEnv];
  if (!key) throw new Error(`LLM_PROVIDER=${provider} needs ${spec.keyEnv} in .env`);
  return new OpenAICompatibleLLM(provider, spec, env.LLM_MODEL || spec.defaultModel, key);
}
