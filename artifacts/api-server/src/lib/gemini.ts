import {
  GoogleGenerativeAI,
  type GenerativeModel,
  type ModelParams,
} from "@google/generative-ai";

export const GEMINI_MODEL = "gemini-2.5-flash";

let client: GoogleGenerativeAI | null = null;

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

function getClient(): GoogleGenerativeAI | null {
  if (client) return client;
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  client = new GoogleGenerativeAI(key);
  return client;
}

export function getModel(params: Omit<ModelParams, "model"> = {}): GenerativeModel | null {
  const c = getClient();
  if (!c) return null;
  return c.getGenerativeModel({ model: GEMINI_MODEL, ...params });
}
