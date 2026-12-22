import { NextRequest, NextResponse } from "next/server";
import { validateChatInput, sanitizeMessage } from "@/lib/chatbot/validation";
import { searchWebsiteKnowledgeScored, getSources } from "@/lib/chatbot/retrieval";
import type { KnowledgeChunk } from "@/lib/chatbot/knowledge-index";
import { generateAIResponse, isAIConfigured } from "@/lib/chatbot/ai-provider";
import { SYSTEM_PROMPT } from "@/lib/chatbot/system-prompt";
import type { ChatMessage, ChatRequest } from "@/lib/chatbot/chatbot-types";

const rateLimitMap = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 20;

let aiDisabledUntil = 0;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const timestamps = rateLimitMap.get(ip) || [];
  const recent = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  recent.push(now);
  rateLimitMap.set(ip, recent);
  if (rateLimitMap.size > 1000) {
    for (const [key, times] of rateLimitMap.entries()) {
      if (times.every((t) => now - t >= RATE_LIMIT_WINDOW_MS)) rateLimitMap.delete(key);
    }
  }
  return recent.length > MAX_REQUESTS_PER_WINDOW;
}

function offTopicResponse(): { answer: string; suggestions: string[] } {
  return {
    answer:
      "I'm here to help with questions about 100Solutionz - our services, AI solutions, projects, or how to work with us. Could you ask something related to our website?",
    suggestions: ["Explore Our Services", "Show Our Portfolio", "Book a Consultation"],
  };
}

function buildFallbackAnswer(
  message: string,
  chunks: KnowledgeChunk[]
): { answer: string; suggestions: string[] } {
  if (chunks.length === 0) {
    return {
      answer: "I don't have verified information about that on the 100Solutionz website. I'd be happy to help with our services, AI solutions, portfolio, or process - or you can reach our team directly at /contact.",
      suggestions: ["Explore Our Services", "Explore AI Solutions", "Show Our Portfolio", "Book a Consultation"],
    };
  }

  const top = chunks[0];
  const rest = chunks.slice(1);

  const lines: string[] = [];
  lines.push("Based on the 100Solutionz website:");
  lines.push("");
  lines.push("**" + top.title + "** - " + (top.content.length > 160 ? top.content.slice(0, 160) + "..." : top.content));
  if (rest.length > 0) {
    lines.push("");
    lines.push("Also relevant: " + rest.map((c) => c.title).join(", ") + ".");
  }
  lines.push("");
  lines.push("Want more detail, or help choosing the right service?");

  const suggestions: string[] = [];
  const cats = new Set(chunks.map((c) => c.category));
  if (cats.has("services")) suggestions.push("Tell me about AI services");
  if (cats.has("portfolio")) suggestions.push("Show Our Portfolio");
  if (cats.has("ai-solutions")) suggestions.push("Explore AI Solutions");
  if (suggestions.length === 0) suggestions.push("How can I start a project?");
  suggestions.push("Book a Consultation");

  return { answer: lines.join("\n"), suggestions: Array.from(new Set(suggestions)).slice(0, 4) };
}

export async function POST(req: NextRequest) {
  try {
    const forwardedFor = req.headers.get("x-forwarded-for");
    const ip = forwardedFor ? forwardedFor.split(",")[0].trim() : "127.0.0.1";

    if (isRateLimited(ip)) {
      return NextResponse.json(
        { success: false, error: "Too many requests. Please wait a moment." },
        { status: 429 }
      );
    }

    let body: ChatRequest;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
    }

    const validationError = validateChatInput(body?.message);
    if (validationError) {
      return NextResponse.json({ success: false, error: validationError }, { status: 400 });
    }

    const message = sanitizeMessage(body.message);
    const history: ChatMessage[] = Array.isArray(body.history)
      ? body.history
          .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .slice(-10)
          .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
      : [];

    const conversationId = typeof body.conversationId === "string" && body.conversationId.trim()
      ? body.conversationId.trim().slice(0, 64)
      : `conv-${Date.now().toString(36)}`;

    const scoredChunks = searchWebsiteKnowledgeScored(message, 4);
    const chunks = scoredChunks.map((s) => s.chunk);
    const topScore = scoredChunks[0]?.score || 0;
    const sources = getSources(chunks);
    const contextText = chunks.map((c) => `[${c.title}] (${c.url})\n${c.content}`).join("\n\n");

    let answer = "";
    let mode: "ai" | "knowledge-search" = "knowledge-search";
    let suggestions: string[] = [];

    const aiAllowed = isAIConfigured() && Date.now() > aiDisabledUntil;
    if (aiAllowed) {
      try {
        const systemPrompt = SYSTEM_PROMPT.replace("{context}", () => contextText || "No relevant website content found.");
        const result = await generateAIResponse(systemPrompt, history, message);
        answer = result.answer;
        mode = result.mode;
        suggestions = ["Explore Our Services", "Show Our Portfolio", "Book a Consultation"];
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("429") || msg.includes("402") || msg.includes("401") || msg.includes("insufficient")) {
          aiDisabledUntil = Date.now() + 10 * 60 * 1000;
        }
        console.warn("AI provider failed, falling back to knowledge search:", err);
        const fb = topScore < 4 ? offTopicResponse() : buildFallbackAnswer(message, chunks);
        answer = fb.answer;
        suggestions = fb.suggestions;
        mode = "knowledge-search";
      }
    } else {
      const fb = topScore < 4 ? offTopicResponse() : buildFallbackAnswer(message, chunks);
      answer = fb.answer;
      suggestions = fb.suggestions;
      mode = "knowledge-search";
    }

    return NextResponse.json(
      {
        success: true,
        answer,
        sources,
        suggestions,
        mode,
        conversationId,
      },
      { status: 200 }
    );
  } catch (err: unknown) {
    console.error("Chat request failed:", err);
    return NextResponse.json({ success: false, error: "Something went wrong. Please try again." }, { status: 500 });
  }
}