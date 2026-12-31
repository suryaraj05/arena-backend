import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length, Matches } from 'class-validator';

export class CreateTeamDto {
  @ApiProperty()
  @IsUUID()
  gameId!: string;

  @ApiProperty({ example: 'Campus Five' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 30)
  name!: string;
}

export class CreateInviteDto {
  @ApiProperty({ example: 'player_two' })
  @IsString()
  @Matches(/^[A-Za-z0-9_]{3,20}$/)
  username!: string;
}
