import { Module } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { RegistrationsService } from '../registrations/registrations.service';
import { EventsService } from './events.service';
import { PaymentsService } from './payments.service';
import { TournamentsController } from './tournaments.controller';
import { TournamentsService } from './tournaments.service';

@Module({
  controllers: [TournamentsController],
  providers: [
    TournamentsService,
    RegistrationsService,
    EventsService,
    PaymentsService,
    AdminGuard,
  ],
})
export class TournamentsModule {}
