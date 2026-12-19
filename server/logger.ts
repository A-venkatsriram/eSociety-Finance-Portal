import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(config: AppConfig): Logger {
  let stream: fs.WriteStream | null = null;
  if (config.logToFile && config.nodeEnv !== 'test') {
    try {
      fs.mkdirSync(config.logDir, { recursive: true });
      stream = fs.createWriteStream(path.join(config.logDir, 'app.log'), { flags: 'a' });
    } catch (error) {
      console.error('[logger] Unable to open log file:', (error as Error).message);
    }
  }

  const emit = (level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) => {
    const entry = { time: new Date().toISOString(), level, message, ...meta };
    const line = JSON.stringify(entry);
    if (config.nodeEnv !== 'test') {
      const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      fn(line);
    }
    stream?.write(`${line}\n`);
  };

  return {
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
  };
}
