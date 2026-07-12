/**
 * Gmail Service
 *
 * Handles Gmail API integration for fetching Google Meet attendance emails.
 * Searches for attendance report emails and extracts spreadsheet links.
 */

import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';
import logger from '../../utils/logger';

export interface AttendanceEmail {
  messageId: string;
  subject: string;
  date: string;
  spreadsheetId: string | null;
  attachments: {
    filename: string;
    mimeType: string;
    attachmentId: string;
  }[];
}

export class GmailService {
  private gmail: ReturnType<typeof google.gmail>;
  private auth: OAuth2Client;

  constructor(accessToken?: string, refreshToken?: string) {
    this.auth = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );

    if (refreshToken) {
      this.auth.setCredentials({
        refresh_token: refreshToken,
        access_token: accessToken,
      });
    } else if (env.GOOGLE_REFRESH_TOKEN) {
      this.auth.setCredentials({
        refresh_token: env.GOOGLE_REFRESH_TOKEN,
      });
    }

    this.gmail = google.gmail({ version: 'v1', auth: this.auth });
  }

  /**
   * Search for Google Meet attendance report emails
   */
  async searchAttendanceEmails(maxResults: number = 50): Promise<AttendanceEmail[]> {
    logger.info('Searching for attendance emails...');

    try {
      const response = await this.gmail.users.messages.list({
        userId: 'me',
        q: 'from:meetings-noreply@google.com subject:"Meeting records" has:attachment',
        maxResults,
      });

      const messages = response.data.messages || [];
      logger.info(`Found ${messages.length} attendance emails`);

      const attendanceEmails: AttendanceEmail[] = [];

      for (const msg of messages) {
        if (!msg.id) continue;

        const email = await this.processAttendanceEmail(msg.id);
        if (email) {
          attendanceEmails.push(email);
        }
      }

      return attendanceEmails;
    } catch (error: any) {
      logger.error('Failed to search attendance emails:', error);
      throw error;
    }
  }

  /**
   * Get recent attendance emails (for cron polling)
   */
  async getRecentEmails(since: Date): Promise<AttendanceEmail[]> {
    logger.info('Checking for recent attendance emails...', { since });

    const dateStr = since.toISOString().split('T')[0].replace(/-/g, '/');

    try {
      const response = await this.gmail.users.messages.list({
        userId: 'me',
        q: `from:meetings-noreply@google.com subject:"Meeting records" has:attachment after:${dateStr}`,
        maxResults: 20,
      });

      const messages = response.data.messages || [];
      logger.info(`Found ${messages.length} recent attendance emails`);

      const attendanceEmails: AttendanceEmail[] = [];

      for (const msg of messages) {
        if (!msg.id) continue;

        const email = await this.processAttendanceEmail(msg.id);
        if (email) {
          attendanceEmails.push(email);
        }
      }

      return attendanceEmails;
    } catch (error: any) {
      logger.error('Failed to get recent emails:', error);
      throw error;
    }
  }

  /**
   * Process a single attendance email to extract spreadsheet info
   */
  async processAttendanceEmail(messageId: string): Promise<AttendanceEmail | null> {
    try {
      const message = await this.gmail.users.messages.get({
        userId: 'me',
        id: messageId,
        format: 'full',
      });

      const headers = message.data.payload?.headers || [];
      const subject = headers.find((h: any) => h.name === 'Subject')?.value || '';
      const date = headers.find((h: any) => h.name === 'Date')?.value || '';

      // Extract body text to find spreadsheet link
      const bodyText = this.extractBodyText(message.data.payload);

      // Find spreadsheet link
      const spreadsheetMatch = bodyText.match(
        /https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/
      );
      const spreadsheetId = spreadsheetMatch ? spreadsheetMatch[1] : null;

      // Find attachments
      const attachments = this.findAttachments(message.data.payload);

      return {
        messageId,
        subject,
        date,
        spreadsheetId,
        attachments,
      };
    } catch (error: any) {
      logger.error('Failed to process attendance email:', error);
      return null;
    }
  }

  /**
   * Download an attachment from an email
   */
  async downloadAttachment(
    messageId: string,
    attachmentId: string
  ): Promise<Buffer> {
    const response = await this.gmail.users.messages.attachments.get({
      userId: 'me',
      messageId,
      id: attachmentId,
    });

    if (!response.data.data) {
      throw new Error('No attachment data');
    }

    return Buffer.from(response.data.data, 'base64url');
  }

  /**
   * Extract text body from email payload
   */
  private extractBodyText(payload: any): string {
    let text = '';

    const walk = (part: any) => {
      if (part.body?.data) {
        const decoded = Buffer.from(part.body.data, 'base64url').toString('utf8');
        if (part.mimeType === 'text/plain') {
          text += decoded;
        }
      }
      for (const sub of part.parts ?? []) {
        walk(sub);
      }
    };

    walk(payload);
    return text;
  }

  /**
   * Find all attachments in email payload
   */
  private findAttachments(payload: any): AttendanceEmail['attachments'] {
    const results: AttendanceEmail['attachments'] = [];

    const walk = (part: any) => {
      if (part.filename && part.body?.attachmentId) {
        results.push({
          filename: part.filename,
          mimeType: part.mimeType || 'application/octet-stream',
          attachmentId: part.body.attachmentId,
        });
      }
      for (const sub of part.parts ?? []) {
        walk(sub);
      }
    };

    walk(payload);
    return results;
  }

  /**
   * Get the OAuth2 client for generating auth URLs
   */
  static getAuthClient(): OAuth2Client {
    return new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );
  }

  /**
   * Generate authorization URL
   */
  static getAuthUrl(): string {
    const authClient = GmailService.getAuthClient();

    return authClient.generateAuthUrl({
      access_type: 'offline',
      scope: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/spreadsheets.readonly',
        'https://www.googleapis.com/auth/drive.readonly',
      ],
      prompt: 'consent',
    });
  }

  /**
   * Exchange authorization code for tokens
   */
  static async getTokensFromCode(code: string): Promise<{
    accessToken: string;
    refreshToken: string;
    expiryDate: number;
  }> {
    const authClient = GmailService.getAuthClient();

    const { tokens } = await authClient.getToken(code);

    return {
      accessToken: tokens.access_token || '',
      refreshToken: tokens.refresh_token || '',
      expiryDate: tokens.expiry_date || 0,
    };
  }
}
