import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/auth.decorators';
import { CreateInviteDto, CreateTeamDto } from './dto';
import { TeamsService } from './teams.service';

@ApiTags('teams')
@ApiBearerAuth()
@Controller()
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Post('teams')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTeamDto) {
    return this.teams.create(user.id, dto);
  }

  @Get('me/teams')
  listMine(@CurrentUser() user: AuthUser) {
    return this.teams.listMine(user.id);
  }

  @Get('teams/:id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.getForMember(user.id, id);
  }

  @Post('teams/:id/invites')
  invite(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateInviteDto,
  ) {
    return this.teams.invite(user.id, id, dto);
  }

  @Get('me/invites')
  listInvites(@CurrentUser() user: AuthUser) {
    return this.teams.listMyInvites(user.id);
  }

  @Post('invites/:id/accept')
  accept(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.accept(user.id, id);
  }

  @Post('invites/:id/reject')
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.reject(user.id, id);
  }

  @Post('invites/:id/cancel')
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.teams.cancel(user.id, id);
  }

  @Post('teams/:id/leave')
  @HttpCode(204)
  async leave(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.teams.leave(user.id, id);
  }

  @Delete('teams/:id/members/:userId')
  @HttpCode(204)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) memberId: string,
  ) {
    await this.teams.removeMember(user.id, id, memberId);
  }
}
