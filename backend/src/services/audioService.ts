/**
 * Audio Transcription Service
 *
 * Provider-agnostic interface for transcribing audio files.
 * To swap providers: change the USE_EXTERNAL_PROVIDER flag below.
 *
 * Supported providers:
 *   - Gemini (default) — uses @google/genai, gemini-3.1-flash-lite (budget model)
 *   - External (Deepgram/Whisper) — set USE_EXTERNAL_PROVIDER = true + add API key to .env
 */

import fs from 'fs';
import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env';
import logger from '../utils/logger';

// ---------------------------------------------------------------------------
// Provider Toggle — flip this boolean to switch transcription engines instantly
// ---------------------------------------------------------------------------

const USE_EXTERNAL_PROVIDER = false;

// ---------------------------------------------------------------------------
// Provider: Gemini (default) — uses gemini-3.1-flash-lite for lowest cost
// ---------------------------------------------------------------------------

class GeminiTranscriptionProvider {
  private ai: GoogleGenAI;
  private model: string;

  constructor() {
    this.ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    this.model = 'gemini-3.1-flash-lite';
  }

  async transcribe(filePath: string): Promise<string> {
    logger.info('Transcribing with Gemini (gemini-3.1-flash-lite)...', { filePath });

    const fileBuffer = fs.readFileSync(filePath);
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

    let lastError: any;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await this.ai.models.generateContent({
          model: this.model,
          contents: [
            {
              inlineData: {
                mimeType,
                data: Buffer.from(fileBuffer).toString('base64'),
              },
            },
            'Transcribe all speech. Include speaker labels (e.g., Speaker 1:). Use timestamps (MM:SS). Output clean transcript only.',
          ],
          config: { maxOutputTokens: 4096 },
        });

        const transcript = response.text || '';
        logger.info('Gemini transcription complete', { length: transcript.length });
        return transcript;
      } catch (err: any) {
        lastError = err;
        const is429 = err?.status === 429 || err?.message?.includes('429') || err?.message?.includes('RESOURCE_EXHAUSTED');
        if (is429 && attempt < 3) {
          const delay = attempt * 15000;
          logger.warn(`Rate limited (429) on attempt ${attempt}, retrying in ${delay / 1000}s...`);
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        if (is429) {
          logger.error('Gemini API quota exhausted. Transcription returning empty.');
          return '[Transcription unavailable — API quota exhausted]';
        }
        throw err;
      }
    }
    throw lastError;
  }
}

// ---------------------------------------------------------------------------
// ExternalTranscriptionProvider — placeholder for Deepgram / Whisper / other STT
// To activate: set USE_EXTERNAL_PROVIDER = true above, implement SDK below.
// This architecture lets you swap from Gemini multimodal audio to text-only
// processing by toggling the boolean and adding the API key to .env.
// ---------------------------------------------------------------------------

class ExternalTranscriptionProvider {
  private apiKey: string;

  constructor() {
    // Read from .env: DEEPGRAM_API_KEY, OPENAI_API_KEY, or WHISPER_API_KEY
    this.apiKey = process.env.DEEPGRAM_API_KEY || process.env.OPENAI_API_KEY || '';
    if (!this.apiKey) {
      logger.warn('ExternalTranscriptionProvider: No API key configured in .env');
    }
  }

  async transcribe(filePath: string): Promise<string> {
    logger.info('Transcribing with External provider...', { filePath });

    // TODO: Implement your chosen STT SDK here. Example flows:
    //
    // --- Deepgram ---
    // import { createClient } from '@deepgram/sdk';
    // const deepgram = createClient(this.apiKey);
    // const fileBuffer = fs.readFileSync(filePath);
    // const { result } = await deepgram.listen.prerecorded.transcribeFile(
    //   { buffer: fileBuffer, mimetype: 'audio/webm' },
    //   { smart_format: true, model: 'nova-2' }
    // );
    // return result.channels[0].alternatives[0].transcript;
    //
    // --- OpenAI Whisper ---
    // import OpenAI from 'openai';
    // const openai = new OpenAI({ apiKey: this.apiKey });
    // const file = fs.createReadStream(filePath);
    // const resp = await openai.audio.transcriptions.create({ file, model: 'whisper-1' });
    // return resp.text;

    throw new Error(
      'ExternalTranscriptionProvider not implemented. ' +
      'Set USE_EXTERNAL_PROVIDER = false to use Gemini, or implement the SDK in audioService.ts.'
    );
  }
}

// ---------------------------------------------------------------------------
// Exported service — single toggle to change providers
// ---------------------------------------------------------------------------

export const AudioTranscriptionService = {
  transcribe: (filePath: string) =>
    USE_EXTERNAL_PROVIDER
      ? new ExternalTranscriptionProvider().transcribe(filePath)
      : new GeminiTranscriptionProvider().transcribe(filePath),
};
