import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['player', 'admin']);
export const inviteStatusEnum = pgEnum('invite_status', [
  'pending',
  'accepted',
  'rejected',
  'cancelled',
]);
export const tournamentStateEnum = pgEnum('tournament_state', [
  'draft',
  'registration_open',
  'registration_closed',
  'cancelled',
]);
export const registrationStateEnum = pgEnum('registration_state', [
  'confirmed',
  'waitlisted',
  'cancelled',
  'pending',
  'approved',
  'rejected',
]);
export const registrationModeEnum = pgEnum('registration_mode', ['team', 'leader']);
export const tournamentRoundEnum = pgEnum('tournament_round', ['qualifier', 'final']);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    username: text('username').notNull(),
    dob: date('dob', { mode: 'string' }).notNull(),
    role: userRoleEnum('role').notNull().default('player'),
    university: text('university'),
    location: text('location'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_username_lower_uidx').on(sql`lower(${t.username})`)],
);

export const games = pgTable('games', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
});

export const gameProfiles = pgTable(
  'game_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id),
    ingameUid: text('ingame_uid').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('game_profiles_game_uid_uidx').on(t.gameId, t.ingameUid),
    uniqueIndex('game_profiles_user_game_uidx').on(t.userId, t.gameId),
    check(
      'game_profiles_ingame_uid_trimmed',
      sql`char_length(${t.ingameUid}) > 0 AND ${t.ingameUid} = btrim(${t.ingameUid})`,
    ),
  ],
);

export const teams = pgTable(
  'teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id),
    name: text('name').notNull(),
    captainId: uuid('captain_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('teams_game_name_lower_uidx').on(t.gameId, sql`lower(${t.name})`)],
);

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] })],
);

export const teamInvites = pgTable(
  'team_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id),
    inviteeId: uuid('invitee_id')
      .notNull()
      .references(() => users.id),
    status: inviteStatusEnum('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('team_invites_pending_uidx')
      .on(t.teamId, t.inviteeId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const tournaments = pgTable(
  'tournaments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id')
      .notNull()
      .references(() => games.id),
    name: text('name').notNull(),
    teamSize: smallint('team_size').notNull(),
    capacity: integer('capacity').notNull(),
    slotsTaken: integer('slots_taken').notNull().default(0),
    state: tournamentStateEnum('state').notNull().default('draft'),
    regOpensAt: timestamp('reg_opens_at', { withTimezone: true }).notNull(),
    regClosesAt: timestamp('reg_closes_at', { withTimezone: true }).notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    nextWaitlistNo: integer('next_waitlist_no').notNull().default(1),
    registrationMode: registrationModeEnum('registration_mode').notNull().default('team'),
    roomDetailsReleaseAt: timestamp('room_details_release_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('tournaments_team_size_chk', sql`${t.teamSize} IN (1, 2, 4)`),
    check('tournaments_capacity_chk', sql`${t.capacity} > 0`),
    check(
      'tournaments_slots_chk',
      sql`${t.slotsTaken} >= 0 AND ${t.slotsTaken} <= ${t.capacity}`,
    ),
    check('tournaments_window_chk', sql`${t.regClosesAt} > ${t.regOpensAt}`),
    check('tournaments_starts_chk', sql`${t.startsAt} > ${t.regClosesAt}`),
    index('tournaments_game_state_idx').on(t.gameId, t.state),
  ],
);

export const registrations = pgTable(
  'registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id),
    teamId: uuid('team_id').references(() => teams.id),
    captainId: uuid('captain_id')
      .notNull()
      .references(() => users.id),
    state: registrationStateEnum('state').notNull(),
    waitlistNo: integer('waitlist_no'),
    squadName: text('squad_name'),
    leaderName: text('leader_name'),
    whatsapp: text('whatsapp'),
    email: text('email'),
    consent18Plus: boolean('consent_18_plus'),
    lobby: smallint('lobby'),
    adminTieBreak: integer('admin_tie_break'),
    finalist: boolean('finalist').notNull().default(false),
    paymentProofMime: text('payment_proof_mime'),
    paymentProofAt: timestamp('payment_proof_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'registrations_waitlist_chk',
      sql`(${t.state} = 'waitlisted' AND ${t.waitlistNo} IS NOT NULL) OR (${t.state} <> 'waitlisted' AND ${t.waitlistNo} IS NULL)`,
    ),
    uniqueIndex('registrations_active_team_uidx')
      .on(t.tournamentId, t.teamId)
      .where(sql`${t.teamId} IS NOT NULL AND ${t.state} NOT IN ('cancelled', 'rejected')`),
    uniqueIndex('registrations_active_solo_uidx')
      .on(t.tournamentId, t.captainId)
      .where(sql`${t.teamId} IS NULL AND ${t.state} NOT IN ('cancelled', 'rejected')`),
    uniqueIndex('registrations_active_squad_name_uidx')
      .on(t.tournamentId, sql`lower(${t.squadName})`)
      .where(sql`${t.squadName} IS NOT NULL AND ${t.state} NOT IN ('cancelled', 'rejected')`),
    index('registrations_waitlist_idx')
      .on(t.tournamentId, t.waitlistNo)
      .where(sql`${t.state} = 'waitlisted'`),
    uniqueIndex('registrations_waitlist_no_uidx')
      .on(t.tournamentId, t.waitlistNo)
      .where(sql`${t.waitlistNo} IS NOT NULL`),
  ],
);

export const registrationPlayers = pgTable(
  'registration_players',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    registrationId: uuid('registration_id')
      .notNull()
      .references(() => registrations.id),
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id),
    userId: uuid('user_id').references(() => users.id),
    ingameUid: text('ingame_uid').notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    uniqueIndex('registration_players_active_user_uidx')
      .on(t.tournamentId, t.userId)
      .where(sql`${t.active} AND ${t.userId} IS NOT NULL`),
    uniqueIndex('registration_players_active_uid_uidx')
      .on(t.tournamentId, t.ingameUid)
      .where(sql`${t.active}`),
  ],
);

export const tournamentRooms = pgTable(
  'tournament_rooms',
  {
    tournamentId: uuid('tournament_id')
      .notNull()
      .references(() => tournaments.id),
    round: tournamentRoundEnum('round').notNull(),
    lobby: smallint('lobby').notNull(),
    roomId: text('room_id').notNull(),
    roomPassword: text('room_password').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tournamentId, t.round, t.lobby] })],
);

export const tournamentAnnouncements = pgTable('tournament_announcements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tournamentId: uuid('tournament_id')
    .notNull()
    .references(() => tournaments.id),
  body: text('body').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const registrationResults = pgTable(
  'registration_results',
  {
    registrationId: uuid('registration_id')
      .notNull()
      .references(() => registrations.id),
    round: tournamentRoundEnum('round').notNull(),
    placement: integer('placement').notNull(),
    kills: integer('kills').notNull(),
  },
  (t) => [primaryKey({ columns: [t.registrationId, t.round] })],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code'),
    responseBody: jsonb('response_body'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);

export const paymentSettings = pgTable('payment_settings', {
  id: boolean('id').primaryKey().default(true),
  upiId: text('upi_id'),
  payeeName: text('payee_name'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const schemaMigrations = pgTable('schema_migrations', {
  id: text('id').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
});
