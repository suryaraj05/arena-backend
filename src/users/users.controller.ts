import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AllowUnonboarded,
  AuthUser,
  CurrentUser,
  CurrentUserId,
} from '../common/auth.decorators';
import { OnboardingDto, UpdateMeDto, UpsertGameProfileDto } from './dto';
import { UsersService } from './users.service';

@ApiTags('me')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Post('onboarding')
  @AllowUnonboarded()
  onboard(
    @CurrentUserId() userId: string,
    @Body() dto: OnboardingDto,
  ): Promise<AuthUser> {
    return this.users.onboard(userId, dto);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser): Omit<AuthUser, 'email'> {
    const { email: _email, ...profile } = user;
    return profile;
  }

  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto): Promise<AuthUser> {
    return this.users.updateMe(user.id, dto);
  }

  @Get('me/game-profiles')
  listGameProfiles(@CurrentUser() user: AuthUser) {
    return this.users.listGameProfiles(user.id);
  }

  @Put('me/game-profiles/:gameId')
  upsertGameProfile(
    @CurrentUser() user: AuthUser,
    @Param('gameId', ParseUUIDPipe) gameId: string,
    @Body() dto: UpsertGameProfileDto,
  ) {
    return this.users.upsertGameProfile(user.id, gameId, dto.ingameUid);
  }
}
