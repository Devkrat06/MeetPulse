/**
 * Meet Logger Bot — Server Entry Point
 *
 * Express app that receives audio uploads from the Chrome extension
 * and runs the AI transcription + analysis pipeline.
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cron from 'node-cron';
import path from 'path';
import fs from 'fs';

import { env } from './config/env';
import logger from './utils/logger';
import prisma from './prisma/client';
import routes from './routes';

const app = express();
const PORT = env.PORT;

// ===========================================
// Middleware
// ===========================================

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve the dashboard UI and recorded audio files
app.use(express.static(path.resolve(process.cwd(), 'src', 'public')));

// Request logging
app.use((_req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.debug(`${_req.method} ${_req.path} ${res.statusCode} ${duration}ms`);
  });
  next();
});

// ===========================================
// Routes
// ===========================================

app.use('/api', routes);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// ===========================================
// Cron Jobs — attendance email polling
// ===========================================

cron.schedule(env.ATTENDANCE_POLL_CRON, async () => {
  logger.info('Running attendance email sync...');
  try {
    const { AttendanceManager } = await import('./services/attendance/attendance.manager');
    const manager = new AttendanceManager();
    if (manager.isConfigured()) {
      const result = await manager.syncAllRecentAttendance();
      logger.info('Attendance sync complete', result);
    } else {
      logger.debug('Attendance services not configured, skipping sync');
    }
  } catch (error) {
    logger.error('Attendance sync cron failed:', error);
  }
});

// ===========================================
// Error Handling
// ===========================================

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ===========================================
// Graceful Shutdown
// ===========================================

const gracefulShutdown = async (signal: string) => {
  logger.info(`${signal} received. Shutting down...`);
  server.close(() => logger.info('HTTP server closed'));
  await prisma.$disconnect();
  logger.info('Database disconnected');
  process.exit(0);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// ===========================================
// Start Server
// ===========================================

const server = app.listen(PORT, () => {
  logger.info(`
  ====================================
  Meet Logger Bot Server (v2 — Extension)
  ====================================
  Port:        ${PORT}
  Environment: ${env.NODE_ENV}
  Frontend:    ${env.FRONTEND_URL}
  ====================================
  `);
});

// Ensure directories
const logsDir = path.resolve('logs');
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

export default app;
