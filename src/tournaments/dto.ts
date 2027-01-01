import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
  Max,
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

  @ApiPropertyOptional({ enum: ['team', 'leader'] })
  @IsOptional()
  @IsIn(['team', 'leader'])
  registrationMode?: 'team' | 'leader';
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

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  roomDetailsReleaseAt?: string | null;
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

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  squadName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  leaderName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[6-9][0-9]{9}$/, { message: 'whatsapp must be an Indian 10-digit number' })
  whatsapp?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(3)
  @Matches(/^\d{5,20}$/, { each: true, message: 'teammateUids must be 5-20 digits' })
  teammateUids?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  @Equals(true)
  consent?: boolean;
}

export class AssignLobbyDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  lobby!: number;
}

export class UpsertRoomDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  roomId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  roomPassword!: string;
}

export class CreateAnnouncementDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  body!: string;
}

export class UpsertResultDto {
  @ApiProperty({ enum: ['qualifier', 'final'] })
  @IsIn(['qualifier', 'final'])
  round!: 'qualifier' | 'final';

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  placement!: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  kills!: number;
}

export class TieBreakDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  adminTieBreak!: number;
}

export class FinalistDto {
  @ApiProperty()
  @IsBoolean()
  finalist!: boolean;
}

export class UpdatePaymentSettingsDto {
  @ApiProperty()
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{2,255}@[A-Za-z0-9.-]{2,64}$/, {
    message: 'upiId must look like name@bank',
  })
  upiId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  payeeName!: string;
}
