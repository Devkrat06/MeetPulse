/**
 * Attendance Manager
 *
 * Orchestrates the attendance data collection flow:
 * 1. Searches for attendance emails in Gmail
 * 2. Extracts spreadsheet links
 * 3. Reads attendance data from Google Sheets
 * 4. Updates meeting records in the database
 * 5. Reconciles bot-tracked participants with attendance report data
 */

import prisma from '../../prisma/client';
import { GmailService, AttendanceEmail } from './gmail.service';
import { SheetsService } from './sheets.service';
import logger from '../../utils/logger';
import { AttendanceRecord } from '../../types';

export class AttendanceManager {
  private gmailService: GmailService | null = null;
  private sheetsService: SheetsService | null = null;

  constructor(accessToken?: string, refreshToken?: string) {
    if (accessToken || refreshToken || process.env.GOOGLE_REFRESH_TOKEN) {
      this.gmailService = new GmailService(accessToken, refreshToken);
      this.sheetsService = new SheetsService(accessToken, refreshToken);
    }
  }

  /**
   * Check if attendance services are configured
   */
  isConfigured(): boolean {
    return this.gmailService !== null && this.sheetsService !== null;
  }

  /**
   * Sync attendance for a specific meeting
   */
  async syncAttendanceForMeeting(
    meetingId: string,
    meetingUrl: string
  ): Promise<AttendanceRecord[]> {
    if (!this.isConfigured()) {
      logger.debug('Attendance services not configured, skipping sync');
      return [];
    }

    logger.info('Syncing attendance for meeting...', { meetingId });

    try {
      // Search for attendance emails
      const emails = await this.gmailService!.searchAttendanceEmails(10);

      // Try to match email to meeting by URL or time
      const matchingEmail = this.findMatchingEmail(emails, meetingUrl);

      if (!matchingEmail) {
        logger.info('No matching attendance email found for meeting');
        return [];
      }

      // Read attendance data
      let records: AttendanceRecord[] = [];

      if (matchingEmail.spreadsheetId) {
        // Read from Google Sheets (preferred)
        records = await this.sheetsService!.readAttendanceSpreadsheet(
          matchingEmail.spreadsheetId
        );
      } else if (matchingEmail.attachments.length > 0) {
        // Fallback: read from CSV attachment
        const csvAttachment = matchingEmail.attachments.find(
          (a) => a.filename.endsWith('.csv') || a.mimeType === 'text/csv'
        );

        if (csvAttachment && this.gmailService) {
          const buffer = await this.gmailService.downloadAttachment(
            matchingEmail.messageId,
            csvAttachment.attachmentId
          );
          records = this.parseCsvAttendance(buffer.toString('utf-8'));
        }
      }

      // Update meeting with attendance data
      await this.updateMeetingAttendance(meetingId, records);

      logger.info('Attendance sync complete', {
        meetingId,
        recordsFound: records.length,
      });

      return records;
    } catch (error) {
      logger.error('Failed to sync attendance:', error);
      return [];
    }
  }

  /**
   * Sync all recent attendance emails (called by cron)
   */
  async syncAllRecentAttendance(): Promise<{
    processed: number;
    updated: number;
  }> {
    if (!this.isConfigured()) {
      logger.debug('Attendance services not configured, skipping sync');
      return { processed: 0, updated: 0 };
    }

    logger.info('Syncing all recent attendance...');

    try {
      // Get last check time
      const watchState = await prisma.gmailWatchState.findFirst({
        where: { userId: 'default' },
      });

      const since = watchState?.lastChecked || new Date(Date.now() - 24 * 60 * 60 * 1000);

      // Get recent emails
      const emails = await this.gmailService!.getRecentEmails(since);

      let processed = 0;
      let updated = 0;

      for (const email of emails) {
        try {
          // Try to find matching meeting
          const meeting = await this.findMeetingByAttendanceEmail(email);

          if (meeting) {
            // Read attendance data
            let records: AttendanceRecord[] = [];

            if (email.spreadsheetId) {
              records = await this.sheetsService!.readAttendanceSpreadsheet(
                email.spreadsheetId
              );
            }

            // Update meeting
            await this.updateMeetingAttendance(meeting.id, records);
            updated++;
          }

          processed++;
        } catch (error) {
          logger.error('Failed to process attendance email:', error);
        }
      }

      // Update watch state
      await prisma.gmailWatchState.upsert({
        where: { userId: 'default' },
        update: {
          lastChecked: new Date(),
          historyId: emails.length.toString(),
        },
        create: {
          userId: 'default',
          lastChecked: new Date(),
          historyId: emails.length.toString(),
          refreshToken: process.env.GOOGLE_REFRESH_TOKEN || '',
        },
      });

      logger.info('Attendance sync complete', { processed, updated });
      return { processed, updated };
    } catch (error) {
      logger.error('Failed to sync all attendance:', error);
      return { processed: 0, updated: 0 };
    }
  }

  /**
   * Find matching meeting for an attendance email
   */
  private async findMeetingByAttendanceEmail(email: AttendanceEmail) {
    // Try to match by meeting URL or title
    // The email subject usually contains meeting info
    const meeting = await prisma.meeting.findFirst({
      where: {
        OR: [
          { title: { contains: email.subject } },
          { url: { contains: email.subject } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });

    return meeting;
  }

  /**
   * Find matching email for a meeting
   */
  private findMatchingEmail(
    emails: AttendanceEmail[],
    meetingUrl: string
  ): AttendanceEmail | null {
    // Simple matching: find email with similar URL or most recent
    // In production, you'd want more sophisticated matching
    return emails[0] || null;
  }

  /**
   * Update meeting attendance data
   */
  private async updateMeetingAttendance(
    meetingId: string,
    records: AttendanceRecord[]
  ): Promise<void> {
    for (const record of records) {
      const email = record.email || undefined;

      // Upsert participant
      await prisma.participant.upsert({
        where: {
          meetingId_email: {
            meetingId,
            email: email || '',
          },
        },
        update: {
          firstName: record.firstName,
          lastName: record.lastName || undefined,
          timeJoined: record.timeJoined,
          timeExited: record.timeExited,
          duration: this.parseDuration(record.duration),
          source: 'attendance_report',
        },
        create: {
          meetingId,
          firstName: record.firstName,
          lastName: record.lastName || undefined,
          email: email || undefined,
          timeJoined: record.timeJoined,
          timeExited: record.timeExited,
          duration: this.parseDuration(record.duration),
          source: 'attendance_report',
        },
      });
    }

    logger.info('Meeting attendance updated', {
      meetingId,
      participants: records.length,
    });
  }

  /**
   * Parse duration string (e.g., "21 min") to seconds
   */
  private parseDuration(durationStr: string): number {
    if (!durationStr) return 0;

    const match = durationStr.match(/(\d+)\s*(min|minute|hour|hr)/i);
    if (!match) return 0;

    const value = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();

    if (unit.startsWith('hour') || unit.startsWith('hr')) {
      return value * 3600;
    }
    return value * 60;
  }

  /**
   * Parse CSV attendance data (fallback)
   */
  private parseCsvAttendance(csvContent: string): AttendanceRecord[] {
    const lines = csvContent.split('\n').filter((line) => line.trim());
    if (lines.length < 2) return [];

    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    const records: AttendanceRecord[] = [];

    for (let i = 1; i < lines.length; i++) {
      const values = lines[i].split(',').map((v) => v.trim());
      const record: AttendanceRecord = {
        firstName: '',
        lastName: '',
        email: '',
        timeJoined: '',
        timeExited: '',
        duration: '',
      };

      headers.forEach((header, index) => {
        const value = values[index] || '';
        if (header.includes('first') && header.includes('name')) {
          record.firstName = value;
        } else if (header.includes('last') && header.includes('name')) {
          record.lastName = value;
        } else if (header.includes('email')) {
          record.email = value;
        } else if (header.includes('time') && header.includes('join')) {
          record.timeJoined = value;
        } else if (header.includes('time') && header.includes('exit')) {
          record.timeExited = value;
        } else if (header.includes('duration')) {
          record.duration = value;
        }
      });

      if (record.firstName || record.email) {
        records.push(record);
      }
    }

    return records;
  }
}
