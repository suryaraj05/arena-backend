import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { AuthUser } from '../common/auth.decorators';
import { isUniqueViolation } from '../common/pg-error';
import { DRIZZLE, Database } from '../db/db.module';
import { gameProfiles, games, users } from '../db/schema';
import { isAtLeast18, isValidDob, kolkataToday } from './age';
import { OnboardingDto, UpdateMeDto } from './dto';

@Injectable()
export class UsersService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async onboard(userId: string, dto: OnboardingDto): Promise<AuthUser> {
    if (!isValidDob(dto.dob)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'dob must be a real calendar date',
      });
    }
    if (dto.dob > kolkataToday()) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'dob cannot be in the future',
      });
    }
    if (!isAtLeast18(dto.dob)) {
      throw new BadRequestException({
        code: 'UNDERAGE',
        message: 'You must be 18 or older',
      });
    }

    try {
      const [row] = await this.db
        .insert(users)
        .values({
          id: userId,
          username: dto.username,
          dob: dto.dob,
          role: 'player',
          university: emptyToNull(dto.university),
          location: emptyToNull(dto.location),
        })
        .returning();
      return toAuthUser(row!);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Username taken or account already onboarded',
        });
      }
      throw err;
    }
  }

  async updateMe(userId: string, dto: UpdateMeDto): Promise<AuthUser> {
    try {
      const [row] = await this.db
        .update(users)
        .set({
          ...(dto.username !== undefined ? { username: dto.username } : {}),
          ...(dto.university !== undefined
            ? { university: emptyToNull(dto.university) }
            : {}),
          ...(dto.location !== undefined ? { location: emptyToNull(dto.location) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId))
        .returning();
      return toAuthUser(row!);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Username taken',
        });
      }
      throw err;
    }
  }

  async listGameProfiles(userId: string) {
    return this.db
      .select({
        gameId: gameProfiles.gameId,
        gameCode: games.code,
        ingameUid: gameProfiles.ingameUid,
      })
      .from(gameProfiles)
      .innerJoin(games, eq(games.id, gameProfiles.gameId))
      .where(eq(gameProfiles.userId, userId));
  }

  async upsertGameProfile(userId: string, gameId: string, ingameUid: string) {
    const trimmed = ingameUid.trim();
    if (!/^[0-9]{5,20}$/.test(trimmed)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'ingameUid must be 5-20 digits',
      });
    }

    const [game] = await this.db
      .select({ id: games.id, code: games.code })
      .from(games)
      .where(eq(games.id, gameId))
      .limit(1);
    if (!game) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Game not found',
      });
    }

    try {
      const [existing] = await this.db
        .select({ id: gameProfiles.id })
        .from(gameProfiles)
        .where(and(eq(gameProfiles.userId, userId), eq(gameProfiles.gameId, gameId)))
        .limit(1);

      if (existing) {
        const [updated] = await this.db
          .update(gameProfiles)
          .set({ ingameUid: trimmed, updatedAt: new Date() })
          .where(eq(gameProfiles.id, existing.id))
          .returning();
        return {
          gameId: updated!.gameId,
          gameCode: game.code,
          ingameUid: updated!.ingameUid,
        };
      }

      const [created] = await this.db
        .insert(gameProfiles)
        .values({ userId, gameId, ingameUid: trimmed })
        .returning();
      return {
        gameId: created!.gameId,
        gameCode: game.code,
        ingameUid: created!.ingameUid,
      };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'In-game UID already taken',
        });
      }
      throw err;
    }
  }
}

function emptyToNull(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function toAuthUser(row: typeof users.$inferSelect): AuthUser {
  return {
    id: row.id,
    username: row.username,
    dob: row.dob,
    role: row.role,
    university: row.university,
    location: row.location,
  };
}
