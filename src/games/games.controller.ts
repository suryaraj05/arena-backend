import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth.decorators';
import { DRIZZLE, Database } from '../db/db.module';
import { games } from '../db/schema';

@ApiTags('games')
@Controller('games')
export class GamesController {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  @Get()
  @Public()
  list() {
    return this.db
      .select({ id: games.id, code: games.code, name: games.name })
      .from(games);
  }
}
