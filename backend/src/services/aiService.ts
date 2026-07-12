/**
 * AI Summary Service
 *
 * Provider-agnostic interface for generating meeting logs from a transcript:
 *   - Highlights extraction (topics, discussions, action items, decisions)
 *   - Summary generation
 *
 * To swap providers: change the import at the bottom of this file.
 *
 * Supported providers:
 *   - Gemini (default) — uses @google/genai
 *   - OpenAI — add OPENAI_API_KEY to .env, swap the export
 *   - Groq — add GROQ_API_KEY to .env, swap the export
 */

import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env';
import logger from '../utils/logger';
import { MeetingHighlights } from '../types';

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

export interface MeetingLogs {
  transcript: string;
  highlights: MeetingHighlights;
  summary: string;
}

// ---------------------------------------------------------------------------
// Provider: Gemini (default)
// ---------------------------------------------------------------------------

class GeminiAISummaryProvider {
  private ai: GoogleGenAI;
  private model: string;

  constructor() {
    this.ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    this.model = 'gemini-3.1-flash-lite';
  }

  private async generateContentWithRetry(contents: string, config?: any, maxRetries = 3): Promise<any> {
    let lastError: any;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await this.ai.models.generateContent({
          model: this.model,
          contents,
          config: { maxOutputTokens: 2048, ...config },
        });
      } catch (err: any) {
        lastError = err;
        const is429 = err?.status === 429 || err?.message?.includes('429') || err?.message?.includes('RESOURCE_EXHAUSTED');
        if (is429 && attempt < maxRetries) {
          const delay = attempt * 15000;
          logger.warn(`Rate limited (429) on attempt ${attempt}, retrying in ${delay / 1000}s...`);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        if (is429) {
          logger.error('Gemini API quota exhausted after all retries. Returning empty results.');
          return { text: '' };
        }
        throw err;
      }
    }
    throw lastError;
  }

  async generateLogs(transcript: string): Promise<Omit<MeetingLogs, 'transcript'>> {
    const highlights = await this.extractHighlights(transcript);
    const summary = await this.generateSummary(transcript, highlights);
    return { highlights, summary };
  }

  private async extractHighlights(transcript: string): Promise<MeetingHighlights> {
    logger.info('Extracting highlights with Gemini...');

    const prompt = `Extract from this transcript: importantTopics (topic, timestamp, keyPoints[], sentiment), majorDiscussions (topic, participants[], timestamp, outcome, disagreementLevel), actionItems (task, owner, deadline), decisions (decision, timestamp), summary. Output raw valid JSON only. No markdown.

Transcript:
${transcript}

JSON:{"summary":"","importantTopics":[{"topic":"","timestamp":"","keyPoints":[],"sentiment":""}],"majorDiscussions":[{"topic":"","participants":[],"timestamp":"","outcome":"","disagreementLevel":""}],"actionItems":[{"task":"","owner":"","deadline":""}],"decisions":[{"decision":"","timestamp":""}]}`;

    const response = await this.generateContentWithRetry(prompt, { responseMimeType: 'application/json' });

    try {
      return JSON.parse(response.text || '{}') as MeetingHighlights;
    } catch {
      return { summary: '', importantTopics: [], majorDiscussions: [], actionItems: [], decisions: [] };
    }
  }

  private async generateSummary(transcript: string, highlights: MeetingHighlights): Promise<string> {
    logger.info('Generating summary with Gemini...');

    const prompt = `Summarize this meeting in ≤200 words. Cover: purpose, key topics, decisions, action items, next steps. Be concise.

Transcript: ${transcript.substring(0, 8000)}${transcript.length > 8000 ? '...' : ''}
Topics: ${highlights.importantTopics.map((t) => t.topic).join(', ')}
Decisions: ${highlights.decisions.map((d) => d.decision).join(', ')}
Actions: ${highlights.actionItems.map((a) => `${a.task}(${a.owner})`).join(', ')}`;

    const response = await this.generateContentWithRetry(prompt);

    return response.text || 'Summary generation failed';
  }
}

// ---------------------------------------------------------------------------
// Provider: OpenAI (example stub — uncomment and add OPENAI_API_KEY)
// ---------------------------------------------------------------------------

/*
class OpenAIAISummaryProvider {
  async generateLogs(transcript: string): Promise<Omit<MeetingLogs, 'transcript'>> {
    // TODO: Implement OpenAI SDK call
    throw new Error('OpenAI provider not implemented yet');
  }
}
*/

// ---------------------------------------------------------------------------
// Provider: Groq (example stub — uncomment and add GROQ_API_KEY)
// ---------------------------------------------------------------------------

/*
class GroqAISummaryProvider {
  async generateLogs(transcript: string): Promise<Omit<MeetingLogs, 'transcript'>> {
    // TODO: Implement Groq SDK call
    throw new Error('Groq provider not implemented yet');
  }
}
*/

// ---------------------------------------------------------------------------
// Exported service — swap this one line to change providers
// ---------------------------------------------------------------------------

export const AISummaryService = {
  generateLogs: (transcript: string) => new GeminiAISummaryProvider().generateLogs(transcript),
};

// To switch providers, replace the export above with:
// export const AISummaryService = {
//   generateLogs: (transcript: string) => new OpenAIAISummaryProvider().generateLogs(transcript),
// };
