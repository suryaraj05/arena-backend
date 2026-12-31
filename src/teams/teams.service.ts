import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { isUniqueViolation } from '../common/pg-error';
import { DRIZZLE, Database } from '../db/db.module';
import { gameProfiles, teamInvites, teamMembers, teams, users } from '../db/schema';
import { CreateInviteDto, CreateTeamDto } from './dto';

const MAX_MEMBERS = 4;

@Injectable()
export class TeamsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async create(userId: string, dto: CreateTeamDto) {
    await this.requireGameProfile(userId, dto.gameId);

    try {
      return await this.db.transaction(async (tx) => {
        const [team] = await tx
          .insert(teams)
          .values({
            gameId: dto.gameId,
            name: dto.name,
            captainId: userId,
          })
          .returning();
        await tx.insert(teamMembers).values({ teamId: team!.id, userId });
        return this.loadTeam(tx, team!.id);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Team name already taken for this game',
        });
      }
      throw err;
    }
  }

  async listMine(userId: string) {
    const rows = await this.db
      .select({
        id: teams.id,
        gameId: teams.gameId,
        name: teams.name,
        captainId: teams.captainId,
      })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(eq(teamMembers.userId, userId));
    return rows;
  }

  async getForMember(userId: string, teamId: string) {
    await this.requireMember(userId, teamId);
    return this.loadTeam(this.db, teamId);
  }

  async invite(captainId: string, teamId: string, dto: CreateInviteDto) {
    const team = await this.requireCaptain(captainId, teamId);
    const [invitee] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.username}) = ${dto.username.toLowerCase()}`)
      .limit(1);
    if (!invitee) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'User not found',
      });
    }
    if (invitee.id === captainId) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Cannot invite yourself',
      });
    }

    const [member] = await this.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, invitee.id)))
      .limit(1);
    if (member) {
      throw new ConflictException({
        code: 'CONFLICT',
        message: 'User is already a team member',
      });
    }

    try {
      const [invite] = await this.db
        .insert(teamInvites)
        .values({ teamId: team.id, inviteeId: invitee.id })
        .returning();
      return invite;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'A pending invite already exists',
        });
      }
      throw err;
    }
  }

  async listMyInvites(userId: string) {
    return this.db
      .select({
        id: teamInvites.id,
        teamId: teamInvites.teamId,
        teamName: teams.name,
        gameId: teams.gameId,
        status: teamInvites.status,
        createdAt: teamInvites.createdAt,
      })
      .from(teamInvites)
      .innerJoin(teams, eq(teams.id, teamInvites.teamId))
      .where(and(eq(teamInvites.inviteeId, userId), eq(teamInvites.status, 'pending')));
  }

  async accept(userId: string, inviteId: string) {
    return this.db.transaction(async (tx) => {
      const invite = await this.lockInviteTeam(tx, inviteId);
      if (invite.inviteeId !== userId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the invitee can accept',
        });
      }
      if (invite.status !== 'pending') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Invite is not pending',
        });
      }

      await this.requireGameProfile(userId, invite.gameId, tx);

      const members = await tx
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(eq(teamMembers.teamId, invite.teamId));
      if (members.length >= MAX_MEMBERS) {
        throw new ConflictException({
          code: 'TEAM_FULL',
          message: 'Team already has 4 members',
        });
      }

      await tx.insert(teamMembers).values({ teamId: invite.teamId, userId });
      await tx
        .update(teamInvites)
        .set({ status: 'accepted', respondedAt: new Date() })
        .where(eq(teamInvites.id, inviteId));
      return this.loadTeam(tx, invite.teamId);
    });
  }

  async reject(userId: string, inviteId: string) {
    return this.db.transaction(async (tx) => {
      const invite = await this.lockInviteTeam(tx, inviteId);
      if (invite.inviteeId !== userId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the invitee can reject',
        });
      }
      if (invite.status !== 'pending') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Invite is not pending',
        });
      }
      const [updated] = await tx
        .update(teamInvites)
        .set({ status: 'rejected', respondedAt: new Date() })
        .where(eq(teamInvites.id, inviteId))
        .returning();
      return updated;
    });
  }

  async cancel(captainId: string, inviteId: string) {
    return this.db.transaction(async (tx) => {
      const invite = await this.lockInviteTeam(tx, inviteId);
      if (invite.captainId !== captainId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the captain can cancel an invite',
        });
      }
      if (invite.status !== 'pending') {
        throw new ConflictException({
          code: 'CONFLICT',
          message: 'Invite is not pending',
        });
      }
      const [updated] = await tx
        .update(teamInvites)
        .set({ status: 'cancelled', respondedAt: new Date() })
        .where(eq(teamInvites.id, inviteId))
        .returning();
      return updated;
    });
  }

  async leave(userId: string, teamId: string) {
    await this.db.transaction(async (tx) => {
      const team = await this.lockTeam(tx, teamId);
      if (team.captainId === userId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Captain cannot leave the team',
        });
      }
      const deleted = await tx
        .delete(teamMembers)
        .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
        .returning();
      if (deleted.length === 0) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Team not found',
        });
      }
    });
  }

  async removeMember(captainId: string, teamId: string, memberId: string) {
    await this.db.transaction(async (tx) => {
      const team = await this.lockTeam(tx, teamId);
      if (team.captainId !== captainId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Only the captain can remove a member',
        });
      }
      if (memberId === team.captainId) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Captain cannot be removed',
        });
      }
      const deleted = await tx
        .delete(teamMembers)
        .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, memberId)))
        .returning();
      if (deleted.length === 0) {
        throw new NotFoundException({
          code: 'NOT_FOUND',
          message: 'Member not found',
        });
      }
    });
  }

  private async lockTeam(tx: Tx, teamId: string) {
    const rows = await tx.execute<{
      id: string;
      game_id: string;
      name: string;
      captain_id: string;
    }>(sql`SELECT id, game_id, name, captain_id FROM teams WHERE id = ${teamId} FOR UPDATE`);
    const team = rows[0];
    if (!team) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Team not found',
      });
    }
    return {
      id: team.id,
      gameId: team.game_id,
      name: team.name,
      captainId: team.captain_id,
    };
  }

  private async lockInviteTeam(tx: Tx, inviteId: string) {
    const [invite] = await tx
      .select()
      .from(teamInvites)
      .where(eq(teamInvites.id, inviteId))
      .limit(1);
    if (!invite) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Invite not found',
      });
    }
    const team = await this.lockTeam(tx, invite.teamId);
    const [fresh] = await tx
      .select()
      .from(teamInvites)
      .where(eq(teamInvites.id, inviteId))
      .limit(1);
    return {
      id: fresh!.id,
      teamId: fresh!.teamId,
      inviteeId: fresh!.inviteeId,
      status: fresh!.status,
      captainId: team.captainId,
      gameId: team.gameId,
    };
  }

  private async requireMember(userId: string, teamId: string) {
    const [row] = await this.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .limit(1);
    if (!row) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Not a team member',
      });
    }
  }

  private async requireCaptain(userId: string, teamId: string) {
    const [team] = await this.db.select().from(teams).where(eq(teams.id, teamId)).limit(1);
    if (!team) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Team not found',
      });
    }
    if (team.captainId !== userId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Only the captain can do this',
      });
    }
    return team;
  }

  private async requireGameProfile(
    userId: string,
    gameId: string,
    db: Tx | Database = this.db,
  ) {
    const [profile] = await db
      .select({ id: gameProfiles.id })
      .from(gameProfiles)
      .where(and(eq(gameProfiles.userId, userId), eq(gameProfiles.gameId, gameId)))
      .limit(1);
    if (!profile) {
      throw new BadRequestException({
        code: 'GAME_PROFILE_REQUIRED',
        message: 'Add a game profile for this game first',
      });
    }
  }

  private async loadTeam(db: Tx | Database, teamId: string) {
    const [team] = await db.select().from(teams).where(eq(teams.id, teamId)).limit(1);
    if (!team) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Team not found',
      });
    }
    const members = await db
      .select({
        userId: teamMembers.userId,
        username: users.username,
        joinedAt: teamMembers.joinedAt,
      })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(eq(teamMembers.teamId, teamId));
    return {
      id: team.id,
      gameId: team.gameId,
      name: team.name,
      captainId: team.captainId,
      members,
    };
  }
}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
