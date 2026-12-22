// All calls to Claude live here. The site is static (GitHub Pages), so it
// calls the API straight from the browser with the user's own key.
import Anthropic from "https://esm.sh/@anthropic-ai/sdk@1.22.0";

// Models that support the server-side refusal fallback ("default" routing).
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

function makeClient(apiKey) {
  return new Anthropic({
    apiKey,
    // The key belongs to the person using the page and never leaves their
    // browser except to api.anthropic.com.
    dangerouslyAllowBrowser: true,
  });
}

function baseParams(model) {
  const p = { model };
  if (FALLBACK_MODELS.has(model)) {
    p.betas = ["server-side-fallback-2026-07-01"];
    p.fallbacks = "default";
  }
  return p;
}

function checkStop(message) {
  if (message.stop_reason === "refusal") {
    const why = message.stop_details?.explanation;
    throw new Error("Claude declined to process this material." + (why ? ` (${why})` : ""));
  }
}

function textOf(message) {
  return message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

// Build the user message: each PDF goes in as a document block Claude reads
// directly (text, diagrams and images). A PDF whose file is no longer stored
// falls back to its extracted text.
function lectureContent(source, pdfs, ask) {
  const blocks = [];
  const textParts = [];
  const sentPdfs = [];
  for (const pdf of pdfs) {
    if (pdf.data) {
      blocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: pdf.data },
        title: pdf.name,
      });
      sentPdfs.push(pdf.name);
    } else if (pdf.text) {
      textParts.push(`--- ${pdf.name} (text extracted from PDF) ---\n${pdf.text}`);
    }
  }
  if (source) textParts.unshift(source);
  let intro = "";
  if (sentPdfs.length) {
    intro = `The attached PDF${sentPdfs.length > 1 ? "s are" : " is"} part of the lecture material (${sentPdfs.join(", ")}). Read every page, including diagrams, charts, equations and images.\n\n`;
  }
  const notes = textParts.length ? `<lecture_notes>\n${textParts.join("\n\n")}\n</lecture_notes>\n\n` : "";
  blocks.push({ type: "text", text: `${intro}${notes}${ask}` });
  return blocks;
}

export function friendlyError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Your API key was rejected. Check it in Settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return "Your API key doesn't have access to this model. Try another model in Settings.";
  if (err instanceof Anthropic.NotFoundError) return "That model isn't available to your account. Pick another one in Settings.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limit reached. Wait a moment and try again.";
  if (err instanceof Anthropic.BadRequestError) return `The request was rejected: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the Claude API. Check your internet connection.";
  if (err instanceof Anthropic.APIError) return `Claude API error: ${err.message}`;
  return err?.message || String(err);
}

const DETAIL = {
  concise: "a concise one-to-two page revision sheet: tight bullet points, key definitions and the must-know facts only",
  comprehensive: "comprehensive study notes that fully explain every concept so a student could learn the topic from them alone",
  exhaustive: "exhaustive, in-depth study notes: explain every concept thoroughly, with worked examples, derivations where relevant, and links between ideas",
};

const NOTES_SYSTEM = `You are an expert university tutor. You turn a student's raw lecture notes into excellent study notes.

Write in Markdown. Use this structure, leaving out any section that doesn't fit the material:
# <Topic title>
## Overview: what this topic is about and why it matters (2-4 sentences)
## Key concepts: one ### subsection per concept, each explained clearly in plain language, building from basics
## Key terms: a table with columns | Term | Definition |
## Worked examples: step-by-step, using the lecture's own examples where it has them
## How it fits together: connections between the concepts, cause and effect, processes in order
## Common mistakes and misconceptions
## Summary: the essential points as a short bullet list
## Check your understanding: 5 open questions a student could be asked in an exam

Rules:
- Stay faithful to the lecture notes. Use their terminology, notation and examples.
- Fix obvious typos and fill gaps in fragmentary notes, but when you add an explanation, fact or example that is not in the notes, mark it with "(added context)" so the student knows to check it.
- If something in the notes looks wrong, keep it but add a short "> ⚠️ Check:" note explaining the concern.
- Use **bold** for important terms the first time they appear.
- Write the notes only: no preamble or sign-off.`;

export async function generateNotes({ apiKey, model, source, pdfs = [], focus, detail, onText }) {
  const client = makeClient(apiKey);
  const focusLine = focus
    ? `Focus the notes on this topic: "${focus}". Cover other material only where it is needed to understand that topic.`
    : "Cover all of the material.";
  const stream = client.beta.messages.stream({
    ...baseParams(model),
    max_tokens: 64000,
    output_config: { effort: "medium" },
    system: NOTES_SYSTEM,
    messages: [
      {
        role: "user",
        content: lectureContent(source, pdfs, `Write ${DETAIL[detail] || DETAIL.comprehensive}. ${focusLine}`),
      },
    ],
  });
  if (onText) stream.on("text", (_delta, snapshot) => onText(snapshot));
  const message = await stream.finalMessage();
  checkStop(message);
  return textOf(message);
}

const QUIZ_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "questions"],
  properties: {
    title: { type: "string", description: "Short quiz title naming the topic" },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["type", "topic", "difficulty", "question", "options", "correct_index", "model_answer", "explanation", "source_quote"],
        properties: {
          type: { type: "string", enum: ["multiple_choice", "true_false", "short_answer"] },
          topic: { type: "string", description: "The sub-topic this question tests, 1-4 words" },
          difficulty: { type: "string", enum: ["easy", "medium", "hard"] },
          question: { type: "string" },
          options: {
            type: "array",
            items: { type: "string" },
            description: "multiple_choice: exactly 4 options. true_false: [\"True\", \"False\"]. short_answer: empty array.",
          },
          correct_index: { type: "integer", description: "Index into options of the correct one; -1 for short_answer" },
          model_answer: { type: "string", description: "The full correct answer in 1-3 sentences" },
          explanation: { type: "string", description: "Why the answer is right and, for multiple choice, why the tempting wrong options are wrong" },
          source_quote: { type: "string", description: "A short verbatim quote from the lecture material that supports the answer, followed by its page in brackets if it came from a PDF, e.g. (p. 4)" },
        },
      },
    },
  },
};

const QUIZ_SYSTEM = `You are an expert university examiner. You write practice quizzes from a student's lecture notes.

Rules:
- Every question must be answerable from the lecture notes, and source_quote must be copied word for word from them.
- Test understanding, not trivia: mix recall ("what is"), understanding ("why/how") and application (apply the idea to a new case).
- Multiple choice: exactly 4 options, one clearly correct; wrong options should be plausible misconceptions, similar in length to the right one. Vary the position of the correct option.
- True/false: options must be exactly ["True", "False"]; make roughly half of them false, and make false statements subtly wrong, not absurd.
- Short answer: options is an empty array and correct_index is -1; the model_answer lists the points a marker would look for.
- Don't repeat questions, and spread them across the material.`;

export async function generateQuiz({ apiKey, model, source, pdfs = [], focus, numQuestions, difficulty, types, avoid = [] }) {
  const client = makeClient(apiKey);
  const typeNames = { multiple_choice: "multiple choice", true_false: "true/false", short_answer: "short answer" };
  const diff = difficulty === "mixed"
    ? "a mix of easy, medium and hard questions"
    : `${difficulty} questions`;
  let ask = `Write a quiz of exactly ${numQuestions} questions: ${diff}, using these question types: ${types.map((t) => typeNames[t]).join(", ")}.`;
  if (focus) ask += ` Focus on this topic: "${focus}".`;
  if (avoid.length) ask += `\n\nThe student has already seen these questions, so write different ones:\n${avoid.map((q) => `- ${q}`).join("\n")}`;

  const stream = client.beta.messages.stream({
    ...baseParams(model),
    max_tokens: 32000,
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: QUIZ_SCHEMA },
    },
    system: QUIZ_SYSTEM,
    messages: [{ role: "user", content: lectureContent(source, pdfs, ask) }],
  });
  const message = await stream.finalMessage();
  checkStop(message);
  if (message.stop_reason === "max_tokens") throw new Error("The quiz was too long to finish. Try fewer questions.");
  let quiz;
  try {
    quiz = JSON.parse(textOf(message));
  } catch {
    throw new Error("Claude's quiz came back in an unexpected format. Please try again.");
  }
  quiz.questions = (quiz.questions || []).filter(validQuestion);
  if (!quiz.questions.length) throw new Error("No usable questions came back. Please try again.");
  return quiz;
}

function validQuestion(q) {
  if (!q || typeof q.question !== "string") return false;
  if (q.type === "short_answer") return true;
  return Array.isArray(q.options) && q.options.length >= 2 &&
    Number.isInteger(q.correct_index) && q.correct_index >= 0 && q.correct_index < q.options.length;
}

const CARDS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["cards"],
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["front", "back", "source_quote"],
        properties: {
          front: { type: "string", description: "One question, term or prompt" },
          back: { type: "string", description: "The answer: short, at most 2-3 sentences" },
          source_quote: { type: "string", description: "A short verbatim quote from the lecture material this card comes from, with its page in brackets if it came from a PDF, e.g. (p. 4)" },
        },
      },
    },
  },
};

const CARDS_SYSTEM = `You make flashcards for a university student from their own lecture material.

Rules:
- Every card must come from the student's material, in its terminology and notation. Don't add facts it doesn't contain.
- One idea per card. Keep the front a clear question or prompt, and the back short enough to recall in one go.
- Cover the material: key terms and definitions, processes and their steps, causes and effects, comparisons, formulas and what their symbols mean, and the examples used.
- Mix "what is" cards with "why" and "how" cards. Avoid yes/no questions and cards that give away their answer.
- No duplicates.`;

export async function generateFlashcards({ apiKey, model, source, pdfs = [], focus, numCards, avoid = [] }) {
  const client = makeClient(apiKey);
  let ask = `Make exactly ${numCards} flashcards from this material.`;
  if (focus) ask += ` Focus on this topic: "${focus}".`;
  if (avoid.length) ask += `\n\nThe student already has cards for these, so make different ones:\n${avoid.map((f) => `- ${f}`).join("\n")}`;
  const stream = client.beta.messages.stream({
    ...baseParams(model),
    max_tokens: 32000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: CARDS_SCHEMA } },
    system: CARDS_SYSTEM,
    messages: [{ role: "user", content: lectureContent(source, pdfs, ask) }],
  });
  const message = await stream.finalMessage();
  checkStop(message);
  if (message.stop_reason === "max_tokens") throw new Error("Too many cards to finish in one go. Try fewer.");
  let out;
  try {
    out = JSON.parse(textOf(message));
  } catch {
    throw new Error("Claude's flashcards came back in an unexpected format. Please try again.");
  }
  const cards = (out.cards || []).filter((c) => c?.front?.trim() && c?.back?.trim());
  if (!cards.length) throw new Error("No usable flashcards came back. Please try again.");
  return cards;
}
