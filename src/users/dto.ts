import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const USERNAME = /^[A-Za-z0-9_]{3,20}$/;

export class OnboardingDto {
  @ApiProperty({ example: 'player_one' })
  @IsString()
  @Matches(USERNAME, {
    message: 'username must be 3-20 characters of letters, numbers, or underscore',
  })
  username!: string;

  @ApiProperty({ example: '2000-01-15' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dob must be YYYY-MM-DD' })
  dob!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  university?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;
}

export class UpdateMeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(USERNAME, {
    message: 'username must be 3-20 characters of letters, numbers, or underscore',
  })
  username?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(120)
  university?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(120)
  location?: string | null;
}

export class UpsertGameProfileDto {
  @ApiProperty({ example: '5123456789' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/^[0-9]{5,20}$/, {
    message: 'ingameUid must be 5-20 digits',
  })
  ingameUid!: string;
}
