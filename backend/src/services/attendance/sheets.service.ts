/**
 * Google Sheets Service
 *
 * Handles reading attendance data from Google Sheets spreadsheets.
 * The attendance report is a Google Sheets file stored on Google Drive.
 */

import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';
import logger from '../../utils/logger';
import { AttendanceRecord } from '../../types';

export class SheetsService {
  private sheets: ReturnType<typeof google.sheets>;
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

    this.sheets = google.sheets({ version: 'v4', auth: this.auth });
  }

  /**
   * Read attendance data from a Google Sheets spreadsheet
   */
  async readAttendanceSpreadsheet(spreadsheetId: string): Promise<AttendanceRecord[]> {
    logger.info('Reading attendance spreadsheet...', { spreadsheetId });

    try {
      // Get spreadsheet metadata to find the correct sheet
      const spreadsheet = await this.sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'sheets.properties',
      });

      const sheets = spreadsheet.data.sheets || [];
      if (sheets.length === 0) {
        logger.warn('No sheets found in spreadsheet');
        return [];
      }

      // Read the first sheet (main attendance data)
      const sheetName = sheets[0].properties?.title || 'Sheet1';
      logger.info(`Reading sheet: ${sheetName}`);

      const response = await this.sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `${sheetName}!A1:Z1000`,
      });

      const rows = response.data.values;
      if (!rows || rows.length < 2) {
        logger.warn('No data rows found in spreadsheet');
        return [];
      }

      // Parse headers from first row
      const headers = rows[0];
      const headerMap: Record<string, number> = {};
      headers.forEach((header: string, index: number) => {
        headerMap[header.toLowerCase()] = index;
      });

      // Map columns to our AttendanceRecord format
      // Expected columns: First name, Last name, Email, Duration, Time joined, Time exited
      const attendanceData: AttendanceRecord[] = rows.slice(1).map((row: string[]) => {
        const getCell = (name: string): string => {
          const index = headerMap[name.toLowerCase()];
          return index !== undefined ? (row[index] || '') : '';
        };

        return {
          firstName: getCell('First name') || getCell('First Name'),
          lastName: getCell('Last name') || getCell('Last Name'),
          email: getCell('Email'),
          timeJoined: getCell('Time joined') || getCell('Time Joined'),
          timeExited: getCell('Time exited') || getCell('Time Exited'),
          duration: getCell('Duration'),
        };
      });

      logger.info(`Parsed ${attendanceData.length} attendance records from spreadsheet`);
      return attendanceData;
    } catch (error: any) {
      logger.error('Failed to read attendance spreadsheet:', error);
      throw error;
    }
  }

  /**
   * Get spreadsheet metadata
   */
  async getSpreadsheetInfo(spreadsheetId: string): Promise<{
    title: string;
    sheetCount: number;
    sheets: string[];
  }> {
    const spreadsheet = await this.sheets.spreadsheets.get({
      spreadsheetId,
      fields: 'properties.title,sheets.properties.title',
    });

    return {
      title: spreadsheet.data.properties?.title || 'Unknown',
      sheetCount: spreadsheet.data.sheets?.length || 0,
      sheets:
        spreadsheet.data.sheets?.map((s: any) => s.properties?.title || '') || [],
    };
  }

  /**
   * Check if we have access to a spreadsheet
   */
  async canAccessSpreadsheet(spreadsheetId: string): Promise<boolean> {
    try {
      await this.sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'spreadsheetId',
      });
      return true;
    } catch {
      return false;
    }
  }
}
