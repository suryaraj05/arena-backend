import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AdminGuard } from '../common/admin.guard';
import { AuthUser, CurrentUser, OptionalUser, Public } from '../common/auth.decorators';
import {
  RegistrationsService,
  requireIdempotencyKey,
} from '../registrations/registrations.service';
import {
  CreateRegistrationDto,
  CreateTournamentDto,
  UpdateTournamentDto,
  UpdateTournamentStateDto,
} from './dto';
import { TournamentsService } from './tournaments.service';

@ApiTags('tournaments')
@Controller()
export class TournamentsController {
  constructor(
    private readonly tournaments: TournamentsService,
    private readonly registrations: RegistrationsService,
  ) {}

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

  @Get('tournaments')
  @Public()
  list(@OptionalUser() user?: AuthUser) {
    return this.tournaments.list(user);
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
