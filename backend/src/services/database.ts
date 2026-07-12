/**
 * Database Service
 *
 * Abstracts all Prisma/SQLite operations for meeting records.
 * The routes layer calls these methods instead of writing Prisma queries directly.
 */

import prisma from '../prisma/client';
import { MeetingStatus, MeetingHighlights } from '../types';
import logger from '../utils/logger';
import { MeetingLogs } from './aiService';

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createMeeting(data: {
  id: string;
  url: string;
  title?: string | null;
  audioPath: string;
}): Promise<void> {
  await prisma.meeting.create({
    data: {
      id: data.id,
      url: data.url,
      title: data.title ?? null,
      status: MeetingStatus.PROCESSING,
      audioPath: data.audioPath,
      startedAt: new Date(),
    },
  });
  logger.info('Meeting created in DB', { id: data.id });
}

// ---------------------------------------------------------------------------
// Update — save each pipeline step result
// ---------------------------------------------------------------------------

export async function saveTranscript(meetingId: string, transcript: string): Promise<void> {
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { transcript },
  });
}

export async function saveHighlights(meetingId: string, highlights: MeetingHighlights): Promise<void> {
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { highlights: JSON.stringify(highlights) },
  });
}

export async function saveSummary(meetingId: string, summary: string): Promise<void> {
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { summary },
  });
}

export async function markCompleted(meetingId: string): Promise<void> {
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { status: MeetingStatus.COMPLETED, endedAt: new Date() },
  });
}

export async function markFailed(meetingId: string): Promise<void> {
  await prisma.meeting.update({
    where: { id: meetingId },
    data: { status: MeetingStatus.FAILED },
  });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getMeeting(id: string) {
  return prisma.meeting.findUnique({
    where: { id },
    include: {
      participants: true,
      chatMessages: { orderBy: { timestamp: 'asc' } },
      events: { orderBy: { timestamp: 'asc' } },
      analytics: true,
    },
  });
}

export async function listMeetings() {
  return prisma.meeting.findMany({
    include: {
      participants: true,
      _count: { select: { chatMessages: true, events: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export async function deleteMeeting(id: string): Promise<{ deleted: boolean; audioPath: string | null }> {
  const meeting = await prisma.meeting.findUnique({ where: { id } });
  if (!meeting) return { deleted: false, audioPath: null };

  const audioPath = meeting.audioPath;

  await prisma.meetingEvent.deleteMany({ where: { meetingId: id } });
  await prisma.chatMessage.deleteMany({ where: { meetingId: id } });
  await prisma.participant.deleteMany({ where: { meetingId: id } });
  await prisma.meetingAnalytics.deleteMany({ where: { meetingId: id } });
  await prisma.meeting.delete({ where: { id } });

  return { deleted: true, audioPath };
}
