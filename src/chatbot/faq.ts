import { coverage, tokens } from "./text";

/** An active, published FAQ (the caller loads only active rows). */
export interface Faq {
  id: string;
  question: string;
  answer: string;
  /** Extra words that should match this FAQ (comma separated in the admin form). */
  keywords: readonly string[];
}

export interface FaqMatch {
  faq: Faq;
  score: number;
}

/** Minimum share of the question's words an FAQ must cover; below it the question goes to retrieval. */
export const FAQ_THRESHOLD = 0.6;

/**
 * The best FAQ for a question, or null. Score = the share of the question's (stemmed, non-stop) words that appear in
 * the FAQ's question or keywords; ties go to the FAQ listed first (the admin's order).
 */
export function matchFaq(question: string, faqs: readonly Faq[], threshold = FAQ_THRESHOLD): FaqMatch | null {
  const q = tokens(question);
  if (q.length === 0) return null;
  let best: FaqMatch | null = null;
  for (const faq of faqs) {
    const target = [...tokens(faq.question), ...faq.keywords.flatMap((k) => tokens(k))];
    const score = coverage(q, target);
    if (score >= threshold && (!best || score > best.score)) best = { faq, score };
  }
  return best;
}
