import { Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';

/** The product name shown in mail (sender and wording). */
export const appName = () => process.env.APP_NAME?.trim() || 'BongoMaker';

/** MAIL_FROM supplies the address; APP_NAME, when set, is the sender's name. */
export function mailFrom(): string | { name: string; address: string } {
  const from = process.env.MAIL_FROM ?? 'no-reply@bongomaker.com';
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  if (process.env.APP_NAME?.trim()) return { name: appName(), address };
  return from.includes('<') ? from : { name: appName(), address };
}

/**
 * Plain SMTP (any provider). Without SMTP_HOST nothing is sent: outside production the
 * message is logged so the flow can be tried locally; in production only a warning is
 * logged, never the link.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private transport?: Transporter;

  private get smtp(): Transporter | undefined {
    if (!process.env.SMTP_HOST) return undefined;
    this.transport ??= createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      // 465 = implicit TLS; 587 upgrades with STARTTLS (required, never plain).
      secure: process.env.SMTP_SECURE === 'true',
      requireTLS: process.env.SMTP_SECURE !== 'true',
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' }
        : undefined,
    });
    return this.transport;
  }

  async send(to: string, subject: string, text: string): Promise<void> {
    const smtp = this.smtp;
    if (!smtp) {
      if (process.env.NODE_ENV === 'production') {
        this.logger.warn(`SMTP_HOST is not set: "${subject}" was not sent`);
      } else {
        this.logger.log(`[mail not sent: SMTP_HOST unset] to ${to}\n${text}`);
      }
      return;
    }
    await smtp.sendMail({
      from: mailFrom(),
      to,
      subject,
      text,
    });
  }
}
