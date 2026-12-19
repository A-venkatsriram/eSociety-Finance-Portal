import nodemailer from 'nodemailer';
import type { AppConfig } from './config.js';
import type { Logger } from './logger.js';
import { maskEmail } from './utils.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface MailResult {
  status: 'SENT' | 'LOGGED' | 'FAILED';
  error?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<MailResult>;
}

export function createMailer(config: AppConfig, logger: Logger): Mailer {
  if (config.mailTransport === 'smtp') {
    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    return {
      async send(message: MailMessage): Promise<MailResult> {
        try {
          await transporter.sendMail({
            from: config.mailFrom,
            to: message.to,
            subject: message.subject,
            text: message.text,
          });
          return { status: 'SENT' };
        } catch (error) {
          logger.error('Reminder email delivery failed', {
            recipient: maskEmail(message.to),
            error: (error as Error).message,
          });
          return { status: 'FAILED', error: (error as Error).message.slice(0, 300) };
        }
      },
    };
  }

  if (config.mailTransport === 'silent') {
    return {
      async send(): Promise<MailResult> {
        return { status: 'LOGGED' };
      },
    };
  }

  // Console / outbox transport: useful for local runs and demos. The reminder is
  // persisted in the `reminders` table with status LOGGED and previewable in the UI.
  return {
    async send(message: MailMessage): Promise<MailResult> {
      logger.info('Reminder email captured by console mail transport', {
        recipient: maskEmail(message.to),
        subject: message.subject,
      });
      return { status: 'LOGGED' };
    },
  };
}
