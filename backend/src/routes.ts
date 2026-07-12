/**
 * API Routes
 *
 * Each endpoint is a thin pipe:
 *   Request → Service A → Service B → Service C → Response
 *
 * To swap providers, change the import in the service files (audioService.ts, aiService.ts).
 * This file should never need to change when providers change.
 */

import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';

import { AudioTranscriptionService } from './services/audioService';
import { AISummaryService } from './services/aiService';
import * as DatabaseService from './services/database';
import { AttendanceManager } from './services/attendance/attendance.manager';
import logger from './utils/logger';

const router = Router();

// ---------------------------------------------------------------------------
// Multer config — store uploaded audio in recordings/
// ---------------------------------------------------------------------------

const RECORDINGS_DIR = path.resolve(process.cwd(), 'src', 'public', 'recordings');
if (!fs.existsSync(RECORDINGS_DIR)) {
  fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, RECORDINGS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.webm';
    cb(null, `${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['audio/webm', 'audio/mp3', 'audio/mpeg', 'audio/wav', 'video/webm'];
    if (allowed.includes(file.mimetype) || file.originalname.match(/\.(webm|mp3|mp4|wav)$/i)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}`));
    }
  },
});

// ---------------------------------------------------------------------------
// POST /api/upload-audio
//
// The pipeline is a clean pipe:
//   1. Transcribe  (AudioTranscriptionService — swap Gemini ↔ Deepgram ↔ Whisper)
//   2. Summarize   (AISummaryService — swap Gemini ↔ OpenAI ↔ Groq)
//   3. Save        (DatabaseService — swap Prisma ↔ any other ORM)
//   4. Export      (SheetsService, GmailService — untouched)
// ---------------------------------------------------------------------------

router.post(
  '/upload-audio',
  upload.single('audio'),
  async (req: Request, res: Response): Promise<void> => {
    const meetingId = uuidv4();

    try {
      if (!req.file) {
        res.status(400).json({ error: 'No audio file provided' });
        return;
      }

      const meetingUrl = (req.body.meetingUrl as string) || 'unknown';
      const meetingTitle = (req.body.meetingTitle as string) || null;

      logger.info('Audio upload received', {
        meetingId,
        filename: req.file.originalname,
        size: req.file.size,
        meetingUrl,
      });

      // Create meeting record in DB
      await DatabaseService.createMeeting({
        id: meetingId,
        url: meetingUrl,
        title: meetingTitle,
        audioPath: req.file.path,
      });

      // Run the pipeline async (don't block the response)
      processAudioPipeline(meetingId, req.file.path, meetingUrl).catch((err) => {
        logger.error('Audio pipeline failed:', err);
      });

      // Return immediately — extension can close the tab
      res.status(202).json({
        success: true,
        meetingId,
        message: 'Audio received, processing started',
      });
    } catch (error: any) {
      logger.error('Upload failed:', error);
      res.status(500).json({ error: error.message || 'Upload failed' });
    }
  }
);

// ---------------------------------------------------------------------------
// GET /api/meetings
// ---------------------------------------------------------------------------

router.get('/meetings', async (_req: Request, res: Response): Promise<void> => {
  try {
    const meetings = await DatabaseService.listMeetings();
    res.json({ meetings });
  } catch (error: any) {
    logger.error('Failed to list meetings:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch meetings' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/meetings/:id
// ---------------------------------------------------------------------------

router.get('/meetings/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params as { id: string };
    logger.info('GET /api/meetings/:id', { requestedId: id });
    const meeting = await DatabaseService.getMeeting(id);

    if (!meeting) {
      logger.warn('Meeting not found', { requestedId: id });
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    const response = {
      ...meeting,
      highlights: meeting.highlights ? JSON.parse(meeting.highlights) : null,
      videoAnalysis: meeting.videoAnalysis ? JSON.parse(meeting.videoAnalysis) : null,
      chatHistory: meeting.chatHistory ? JSON.parse(meeting.chatHistory) : null,
    };

    res.json({ meeting: response });
  } catch (error: any) {
    logger.error('Failed to get meeting:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch meeting' });
  }
});

// ---------------------------------------------------------------------------
// DELETE /api/meetings/:id
// ---------------------------------------------------------------------------

router.delete('/meetings/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params as { id: string };
    const { deleted, audioPath } = await DatabaseService.deleteMeeting(id);

    if (!deleted) {
      res.status(404).json({ error: 'Meeting not found' });
      return;
    }

    // Clean up audio file from disk
    if (audioPath && fs.existsSync(audioPath)) {
      fs.unlinkSync(audioPath);
    }

    res.json({ success: true, message: 'Meeting deleted' });
  } catch (error: any) {
    logger.error('Failed to delete meeting:', error);
    res.status(500).json({ error: error.message || 'Failed to delete meeting' });
  }
});

// ---------------------------------------------------------------------------
// Pipeline — runs async after upload
// ---------------------------------------------------------------------------

async function processAudioPipeline(
  meetingId: string,
  audioPath: string,
  meetingUrl: string
): Promise<void> {
  try {
    // STEP 1: Transcribe (swap providers in audioService.ts)
    logger.info('[Pipeline] Step 1: Transcribing...', { meetingId });
    const transcript = await AudioTranscriptionService.transcribe(audioPath);
    await DatabaseService.saveTranscript(meetingId, transcript);

    // STEP 2: Generate highlights + summary (swap providers in aiService.ts)
    logger.info('[Pipeline] Step 2: Generating logs...', { meetingId });
    const { highlights, summary } = await AISummaryService.generateLogs(transcript);
    await DatabaseService.saveHighlights(meetingId, highlights);
    await DatabaseService.saveSummary(meetingId, summary);

    // STEP 3: Mark completed
    await DatabaseService.markCompleted(meetingId);
    logger.info('[Pipeline] Complete', { meetingId });

    // STEP 4: Downstream (attendance sync — optional, non-blocking)
    try {
      const manager = new AttendanceManager();
      if (manager.isConfigured()) {
        await manager.syncAttendanceForMeeting(meetingId, meetingUrl);
      }
    } catch (e) {
      logger.debug('[Pipeline] Attendance sync skipped:', e);
    }
  } catch (error) {
    logger.error('[Pipeline] Failed:', error);
    await DatabaseService.markFailed(meetingId);
  }
}

export default router;
