import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { AdminGuard } from '../common/admin.guard';
import { AuthUser, CurrentUser, OptionalUser, Public } from '../common/auth.decorators';
import {
  RegistrationsService,
  requireIdempotencyKey,
} from '../registrations/registrations.service';
import {
  AssignLobbyDto,
  CreateAnnouncementDto,
  CreateRegistrationDto,
  CreateTournamentDto,
  FinalistDto,
  TieBreakDto,
  UpdatePaymentSettingsDto,
  UpdateTournamentDto,
  UpdateTournamentStateDto,
  UpsertResultDto,
  UpsertRoomDto,
} from './dto';
import { EventsService } from './events.service';
import { PaymentsService } from './payments.service';
import { TournamentsService } from './tournaments.service';

@ApiTags('tournaments')
@Controller()
export class TournamentsController {
  constructor(
    private readonly tournaments: TournamentsService,
    private readonly registrations: RegistrationsService,
    private readonly events: EventsService,
    private readonly payments: PaymentsService,
  ) {}

  @Get('payment-settings')
  @Public()
  paymentSettings() {
    return this.payments.get();
  }

  @Put('admin/payment-settings')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  updatePaymentSettings(@Body() dto: UpdatePaymentSettingsDto) {
    return this.payments.update(dto);
  }

  @Post('admin/tournaments')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTournamentDto) {
    return this.tournaments.create(user.id, dto);
  }

  @Patch('admin/tournaments/:id')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTournamentDto,
  ) {
    return this.tournaments.update(id, dto);
  }

  @Post('admin/tournaments/:id/state')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  changeState(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTournamentStateDto,
  ) {
    return this.tournaments.changeState(id, dto);
  }

  @Get('admin/tournaments/:id/registrations')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  adminRegistrations(@Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.listRegistrations(id);
  }

  @Post('admin/tournaments/:id/announcements')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  announce(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAnnouncementDto,
  ) {
    return this.events.createAnnouncement(user.id, id, dto.body);
  }

  @Put('admin/tournaments/:id/rooms/:round/:lobby')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  setRoom(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('round') round: string,
    @Param('lobby', ParseIntPipe) lobby: number,
    @Body() dto: UpsertRoomDto,
  ) {
    if (round !== 'qualifier' && round !== 'final') {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'round must be qualifier or final',
      });
    }
    return this.events.upsertRoom(id, round, lobby, dto.roomId, dto.roomPassword);
  }

  @Post('admin/tournaments/:id/finalists')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  computeFinalists(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.computeFinalists(id);
  }

  @Post('admin/registrations/:id/approve')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.approve(id);
  }

  @Post('admin/registrations/:id/reject')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  reject(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.reject(id);
  }

  @Patch('admin/registrations/:id/lobby')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  lobby(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignLobbyDto) {
    return this.events.assignLobby(id, dto.lobby);
  }

  @Patch('admin/registrations/:id/result')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  result(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpsertResultDto) {
    return this.events.upsertResult(id, dto.round, dto.placement, dto.kills);
  }

  @Patch('admin/registrations/:id/tie-break')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  tieBreak(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TieBreakDto) {
    return this.events.setTieBreak(id, dto.adminTieBreak);
  }

  @Patch('admin/registrations/:id/finalist')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  finalist(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FinalistDto) {
    return this.events.setFinalist(id, dto.finalist);
  }

  @Get('tournaments')
  @Public()
  list(@OptionalUser() user?: AuthUser) {
    return this.tournaments.list(user);
  }

  @Get('tournaments/:id/leaderboard')
  @Public()
  leaderboard(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.leaderboard(id);
  }

  @Get('tournaments/:id')
  @Public()
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @OptionalUser() user?: AuthUser,
  ) {
    return this.tournaments.get(id, user);
  }

  @Post('tournaments/:id/registrations')
  @ApiBearerAuth()
  async register(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateRegistrationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.registrations.register(
      user.id,
      user.email ?? null,
      id,
      dto,
      requireIdempotencyKey(idempotencyKey),
      `/api/v1/tournaments/${id}/registrations`,
    );
    res.status(result.status);
    return result.body;
  }

  @Get('tournaments/:id/registrations/me')
  @ApiBearerAuth()
  myRegistration(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.registrations.mine(user.id, id);
  }

  @Get('tournaments/:id/announcements')
  @ApiBearerAuth()
  announcements(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.events.announcements(user.id, id);
  }

  @Get('tournaments/:id/room')
  @ApiBearerAuth()
  room(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('round') round?: string,
  ) {
    return this.events.room(user.id, id, round === 'final' ? 'final' : 'qualifier');
  }

  @Post('registrations/:id/payment-proof')
  @ApiBearerAuth()
  savePaymentProof(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    return this.registrations.savePaymentProof(user.id, id, req.body);
  }

  @Get('registrations/:id/payment-proof')
  @ApiBearerAuth()
  @Header('Cache-Control', 'private, no-store')
  async myPaymentProof(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const proof = await this.registrations.paymentProof(user.id, id, false);
    return new StreamableFile(proof.bytes, { type: proof.mime, disposition: 'inline' });
  }

  @Get('admin/registrations/:id/payment-proof')
  @ApiBearerAuth()
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  async adminPaymentProof(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const proof = await this.registrations.paymentProof(user.id, id, true);
    return new StreamableFile(proof.bytes, { type: proof.mime, disposition: 'inline' });
  }

  @Post('registrations/:id/cancel')
  @ApiBearerAuth()
  async cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.registrations.cancel(
      user.id,
      id,
      requireIdempotencyKey(idempotencyKey),
      `/api/v1/registrations/${id}/cancel`,
    );
    res.status(result.status);
    return result.body;
  }
}
