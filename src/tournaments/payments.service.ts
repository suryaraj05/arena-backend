import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DRIZZLE, Database } from '../db/db.module';
import { paymentSettings } from '../db/schema';
import { UpdatePaymentSettingsDto } from './dto';

@Injectable()
export class PaymentsService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  async get() {
    const [row] = await this.db
      .select({
        upiId: paymentSettings.upiId,
        payeeName: paymentSettings.payeeName,
        updatedAt: paymentSettings.updatedAt,
      })
      .from(paymentSettings)
      .where(eq(paymentSettings.id, true))
      .limit(1);
    return {
      upiId: row?.upiId ?? null,
      payeeName: row?.payeeName ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async update(dto: UpdatePaymentSettingsDto) {
    const [row] = await this.db
      .update(paymentSettings)
      .set({
        upiId: dto.upiId.trim(),
        payeeName: dto.payeeName.trim(),
        updatedAt: new Date(),
      })
      .where(eq(paymentSettings.id, true))
      .returning({
        upiId: paymentSettings.upiId,
        payeeName: paymentSettings.payeeName,
        updatedAt: paymentSettings.updatedAt,
      });
    return row!;
  }
}
