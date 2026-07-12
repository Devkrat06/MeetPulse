export enum MeetingStatus {
  PENDING = 'pending',
  RECORDING = 'recording',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

export enum ParticipantSource {
  EXTENSION = 'extension',
  ATTENDANCE_REPORT = 'attendance_report',
}

export enum EventType {
  JOIN = 'JOIN',
  LEAVE = 'LEAVE',
  CHAT = 'CHAT',
  SPEAKING = 'SPEAKING',
}

export interface MeetingEvent {
  id: string;
  meetingId: string;
  participantId?: string;
  type: EventType;
  content?: string;
  timestamp: Date;
}

export interface AttendanceRecord {
  firstName: string;
  lastName: string;
  email: string;
  timeJoined: string;
  timeExited: string;
  duration: string;
}

export interface ParticipantStats {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  duration: number;
  joinCount: number;
  segments: { joinedAt: Date; leftAt: Date; duration: number }[];
}

export interface MeetingHighlights {
  summary: string;
  importantTopics: {
    topic: string;
    timestamp: string;
    keyPoints: string[];
    sentiment: 'positive' | 'negative' | 'neutral';
  }[];
  majorDiscussions: {
    topic: string;
    participants: string[];
    timestamp: string;
    outcome: string;
    disagreementLevel: 'low' | 'medium' | 'high';
  }[];
  actionItems: {
    task: string;
    owner: string;
    deadline: string;
  }[];
  decisions: {
    decision: string;
    timestamp: string;
  }[];
}

export interface VideoAnalysis {
  visualEvents: {
    event: string;
    timestamp: string;
    description: string;
  }[];
  participantActions: {
    name: string;
    actions: {
      action: string;
      timestamp: string;
      context: string;
    }[];
  }[];
}

export interface ChatMessage {
  id: string;
  meetingId: string;
  sender: string;
  content: string;
  timestamp: Date;
}

export interface MeetingAnalytics {
  totalDuration: number;
  participantCount: number;
  avgDuration: number;
  longestSession: string;
  talkTimeDistribution: { name: string; duration: number; percentage: number }[];
}

export interface GeminiTranscriptResult {
  transcript: string;
  segments: {
    speaker: string;
    text: string;
    startTime: string;
    endTime: string;
  }[];
}
