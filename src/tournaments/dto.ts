import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  MinLength,
} from 'class-validator';

export class CreateTournamentDto {
  @ApiProperty()
  @IsUUID()
  gameId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  name!: string;

  @ApiProperty({ enum: [1, 2, 4] })
  @Type(() => Number)
  @IsIn([1, 2, 4])
  teamSize!: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity!: number;

  @ApiProperty()
  @IsDateString()
  regOpensAt!: string;

  @ApiProperty()
  @IsDateString()
  regClosesAt!: string;

  @ApiProperty()
  @IsDateString()
  startsAt!: string;
}

export class UpdateTournamentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  gameId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @ApiPropertyOptional({ enum: [1, 2, 4] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([1, 2, 4])
  teamSize?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  regOpensAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  regClosesAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startsAt?: string;
}

export class UpdateTournamentStateDto {
  @ApiProperty({
    enum: ['draft', 'registration_open', 'registration_closed', 'cancelled'],
  })
  @IsIn(['draft', 'registration_open', 'registration_closed', 'cancelled'])
  state!: 'draft' | 'registration_open' | 'registration_closed' | 'cancelled';
}

export class CreateRegistrationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  teamId?: string;
}
