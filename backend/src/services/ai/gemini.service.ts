/**
 * Gemini AI Service
 *
 * Handles all AI processing:
 * 1. Audio transcription
 * 2. Video analysis (visual events, participant actions)
 * 3. Highlight extraction (important topics, major discussions)
 * 4. Summary generation
 * 5. Structured output with JSON schema
 */

import { GoogleGenAI, createPartFromUri } from '@google/genai';
import fs from 'fs';
import { env } from '../../config/env';
import logger from '../../utils/logger';
import { MeetingHighlights, VideoAnalysis, GeminiTranscriptResult } from '../../types';

export class GeminiService {
  private ai: GoogleGenAI;
  private model: string;

  constructor() {
    this.ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    this.model = 'gemini-3.1-flash-lite';
  }

  private async generateWithRetry(contents: string | any[], config?: any, maxRetries = 3): Promise<any> {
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
          logger.error('Gemini API quota exhausted. Returning empty result.');
          return { text: '' };
        }
        throw err;
      }
    }
    throw lastError;
  }

  /**
   * Transcribe audio from an uploaded file (webm, mp3, mp4, wav)
   */
  async transcribeAudio(filePath: string): Promise<string> {
    logger.info('Transcribing audio with Gemini...', { filePath });

    const fileBuffer = fs.readFileSync(filePath);

    // Detect MIME type from file extension
    const ext = filePath.split('.').pop()?.toLowerCase() || 'webm';
    const mimeMap: Record<string, string> = {
      webm: 'audio/webm',
      mp3: 'audio/mpeg',
      mp4: 'video/mp4',
      wav: 'audio/wav',
      m4a: 'audio/mp4',
     ogg: 'audio/ogg',
    };
    const mimeType = mimeMap[ext] || 'audio/webm';

    const response = await this.generateWithRetry(
      [
        {
          inlineData: {
            mimeType,
            data: Buffer.from(fileBuffer).toString('base64'),
          },
        },
        'Transcribe all speech. Include speaker labels (Speaker 1:, Speaker 2:). Use timestamps (MM:SS). Output clean transcript only.',
      ],
      { maxOutputTokens: 4096 }
    );

    const transcript = response.text || '';
    logger.info('Transcription complete', { length: transcript.length });
    return transcript;
  }

  /**
   * Extract highlights from transcript
   */
  async extractHighlights(
    transcript: string,
    chatContext?: string
  ): Promise<MeetingHighlights> {
    logger.info('Extracting meeting highlights...');

    const prompt = `Extract from this transcript: importantTopics (topic, timestamp, keyPoints[], sentiment), majorDiscussions (topic, participants[], timestamp, outcome, disagreementLevel), actionItems (task, owner, deadline), decisions (decision, timestamp), summary. Output raw valid JSON only. No markdown.${chatContext ? ` Chat: ${chatContext.substring(0, 1500)}` : ''}

Transcript:
${transcript}

JSON:{"summary":"","importantTopics":[{"topic":"","timestamp":"","keyPoints":[],"sentiment":""}],"majorDiscussions":[{"topic":"","participants":[],"timestamp":"","outcome":"","disagreementLevel":""}],"actionItems":[{"task":"","owner":"","deadline":""}],"decisions":[{"decision":"","timestamp":""}]}`;

    const response = await this.generateWithRetry(prompt, { responseMimeType: 'application/json' });

    try {
      const highlights = JSON.parse(response.text || '{}') as MeetingHighlights;
      logger.info('Highlights extracted', {
        topics: highlights.importantTopics?.length || 0,
        discussions: highlights.majorDiscussions?.length || 0,
        actionItems: highlights.actionItems?.length || 0,
      });
      return highlights;
    } catch (e) {
      logger.error('Failed to parse highlights JSON:', e);
      return {
        summary: 'Failed to extract highlights',
        importantTopics: [],
        majorDiscussions: [],
        actionItems: [],
        decisions: [],
      };
    }
  }

  /**
   * Generate a meeting summary
   */
  async generateSummary(
    transcript: string,
    highlights: MeetingHighlights
  ): Promise<string> {
    logger.info('Generating meeting summary...');

    const prompt = `Summarize this meeting in ≤200 words. Cover: purpose, topics, decisions, actions, next steps. Be concise.

Transcript: ${transcript.substring(0, 8000)}${transcript.length > 8000 ? '...' : ''}
Topics: ${highlights.importantTopics.map((t) => t.topic).join(', ')}
Decisions: ${highlights.decisions.map((d) => d.decision).join(', ')}
Actions: ${highlights.actionItems.map((a) => `${a.task}(${a.owner})`).join(', ')}`;

    const response = await this.generateWithRetry(prompt);

    return response.text || 'Summary generation failed';
  }

  /**
   * Analyze video for visual events and participant actions
   */
  async analyzeMeeting(
    videoPath: string,
    transcript: string,
    chatContext?: string
  ): Promise<VideoAnalysis> {
    logger.info('Analyzing meeting video with Gemini...', { videoPath });

    const fileBuffer = fs.readFileSync(videoPath);
    const base64Data = Buffer.from(fileBuffer).toString('base64');

    const prompt = `Analyze this meeting recording video along with the transcript.

Transcript:
${transcript.substring(0, 5000)} ${transcript.length > 5000 ? '...[truncated]' : ''}

${chatContext ? `Chat messages:\n${chatContext.substring(0, 2000)}\n` : ''}

Identify:
1. Visual events (slides shown, demos, whiteboard activity, screen sharing)
2. Participant actions (who spoke when, who presented, who shared screen)

Return ONLY valid JSON:
{
  "visualEvents": [
    {
      "event": "Event type (slide, demo, screen-share, etc.)",
      "timestamp": "MM:SS",
      "description": "What happened"
    }
  ],
  "participantActions": [
    {
      "name": "Participant name",
      "actions": [
        {
          "action": "What they did",
          "timestamp": "MM:SS",
          "context": "Additional context"
        }
      ]
    }
  ]
}`;

    const response = await this.generateWithRetry([
      createPartFromUri(`data:video/mp4;base64,${base64Data}`, 'video/mp4'),
      prompt,
    ]);

    try {
      const analysis = JSON.parse(response.text || '{}') as VideoAnalysis;
      logger.info('Video analysis complete', {
        visualEvents: analysis.visualEvents?.length || 0,
        participants: analysis.participantActions?.length || 0,
      });
      return analysis;
    } catch (e) {
      logger.error('Failed to parse video analysis JSON:', e);
      return {
        visualEvents: [],
        participantActions: [],
      };
    }
  }

  /**
   * Answer a question about a meeting
   */
  async answerQuestion(
    question: string,
    transcript: string,
    highlights: MeetingHighlights,
    chatContext?: string
  ): Promise<string> {
    const prompt = `Answer based ONLY on this meeting data. If info unavailable, say so.

Transcript: ${transcript.substring(0, 6000)}${transcript.length > 6000 ? '...' : ''}
Summary: ${highlights.summary}
Topics: ${highlights.importantTopics.map((t) => `${t.topic}: ${t.keyPoints.join(', ')}`).join('; ')}
Decisions: ${highlights.decisions.map((d) => d.decision).join('; ')}
Actions: ${highlights.actionItems.map((a) => `${a.task}(${a.owner})`).join('; ')}${chatContext ? ` Chat: ${chatContext.substring(0, 1500)}` : ''}

Q: ${question}
A:`;

    const response = await this.generateWithRetry(prompt);

    return response.text || 'I could not find an answer to your question.';
  }
}
