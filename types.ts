
export type Role = 'user' | 'assistant';

export interface Message {
  role: Role;
  content: string;
}

export interface InterviewState {
  step: 'setup' | 'interview';
  resume: string;
  jd: string;
}

export interface AudioProcessingRefs {
  recognition: any;
  audioContext: AudioContext | null;
  nextStartTime: number;
}
