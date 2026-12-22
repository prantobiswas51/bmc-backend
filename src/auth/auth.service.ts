import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Repository } from 'typeorm';
import {
  hashSecret,
  randomToken,
  sha256,
  verifySecret,
} from '../common/secrets.js';
import { User } from '../users/user.entity.js';
import { LoginDto, RegisterDto } from './auth.dto.js';
import { appName, MailerService } from './mailer.service.js';
import { PasswordResetToken } from './password-reset-token.entity.js';
import { RefreshToken } from './refresh-token.entity.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  user: Pick<User, 'id' | 'name' | 'email'>;
}

const ROTATION_GRACE_MS = 10_000;
const RESET_TTL_MS = 60 * 60 * 1000; // a reset link works for one hour
const RESET_MIN_INTERVAL_MS = 60 * 1000; // at most one mail a minute per account
const REFRESH_TTL_MS =
  Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 30) * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>,
    @InjectRepository(PasswordResetToken)
    private readonly resetTokens: Repository<PasswordResetToken>,
    private readonly jwt: JwtService,
    private readonly mailer: MailerService,
  ) {}

  private readonly logger = new Logger(AuthService.name);

  async register(dto: RegisterDto): Promise<AuthTokens> {
    if (await this.users.existsBy({ email: dto.email })) {
      throw new ConflictException('Email is already registered');
    }
    const user = await this.users.save(
      this.users.create({
        name: dto.name,
        email: dto.email,
        passwordHash: await hashSecret(dto.password),
      }),
    );
    return this.issueTokens(user);
  }

  async login(dto: LoginDto): Promise<AuthTokens> {
    const user = await this.users.findOne({
      where: { email: dto.email },
      select: { id: true, name: true, email: true, passwordHash: true },
    });
    if (!user || !(await verifySecret(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.issueTokens(user);
  }

  /**
   * Rotates the refresh token. Reusing an old one (after a 10 s grace window for
   * concurrent requests) revokes every session of that user.
   */
  async refresh(token: string): Promise<AuthTokens> {
    const stored = await this.refreshTokens.findOne({
      where: { tokenHash: sha256(token) },
      relations: { user: true },
    });
    if (!stored?.user || stored.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (stored.revokedAt) {
      // Parallel requests (e.g. two tabs, prefetches) may refresh the same token at
      // once; tolerate that for a few seconds instead of logging the user out.
      if (
        stored.rotatedAt &&
        Date.now() - stored.rotatedAt.getTime() < ROTATION_GRACE_MS
      ) {
        return this.issueTokens(stored.user);
      }
      await this.revokeAll(stored.userId);
      throw new UnauthorizedException('Refresh token was already used');
    }
    const now = new Date();
    await this.refreshTokens.update(
      { id: stored.id, revokedAt: IsNull() },
      { revokedAt: now, rotatedAt: now },
    );
    return this.issueTokens(stored.user);
  }

  async logout(token: string): Promise<void> {
    await this.refreshTokens.update(
      { tokenHash: sha256(token), revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  /**
   * Sends a reset link when the email belongs to an account. Returns the same way either
   * way (and before the mail goes out), so it cannot be used to find out who has one.
   */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.users.findOneBy({ email });
    if (!user) return;
    // The panel address comes only from the environment; without it no link can be built.
    const base = process.env.APP_URL?.replace(/\/+$/, '');
    if (!base) {
      this.logger.error('APP_URL is not set, so no password reset mail was sent');
      return;
    }
    const recent = await this.resetTokens.existsBy({
      userId: user.id,
      usedAt: IsNull(),
      createdAt: MoreThan(new Date(Date.now() - RESET_MIN_INTERVAL_MS)),
    });
    if (recent) return;

    const token = randomToken();
    await this.resetTokens.insert({
      userId: user.id,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });
    const link = `${base}/reset-password?token=${token}`;
    void this.mailer
      .send(
        user.email,
        `Reset your ${appName()} password`,
        `Hi ${user.name},\n\nUse this link to choose a new password. It works once and expires in 1 hour:\n\n${link}\n\nIf you did not ask for this, ignore this email. Your password stays the same.`,
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Reset mail to user ${user.id} failed: ${String(error)}`,
        ),
      );
  }

  /** Sets a new password from a link. Every session of that account is signed out. */
  async resetPassword(token: string, password: string): Promise<void> {
    const invalid = new BadRequestException('Invalid or expired reset link');
    const stored = await this.resetTokens.findOneBy({
      tokenHash: sha256(token),
    });
    if (!stored || stored.usedAt || stored.expiresAt < new Date()) {
      throw invalid;
    }
    // Claim the link first, so two requests cannot both use it.
    const claimed = await this.resetTokens.update(
      { id: stored.id, usedAt: IsNull() },
      { usedAt: new Date() },
    );
    if (!claimed.affected) throw invalid;

    await this.users.update(stored.userId, {
      passwordHash: await hashSecret(password),
    });
    await this.resetTokens.update(
      { userId: stored.userId, usedAt: IsNull() },
      { usedAt: new Date() },
    );
    await this.revokeAll(stored.userId);
  }

  async me(userId: string): Promise<User> {
    const user = await this.users.findOneBy({ id: userId });
    if (!user) {
      throw new NotFoundException();
    }
    return user;
  }

  private async revokeAll(userId: string): Promise<void> {
    await this.refreshTokens.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    // No grace for anything in a revoked family.
    await this.refreshTokens.update({ userId }, { rotatedAt: null });
  }

  private async issueTokens(user: User): Promise<AuthTokens> {
    const refreshToken = randomToken();
    await this.refreshTokens.insert({
      userId: user.id,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
    });
    return {
      accessToken: await this.jwt.signAsync({ sub: user.id }),
      refreshToken,
      user: { id: user.id, name: user.name, email: user.email },
    };
  }
}
