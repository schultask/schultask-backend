import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AuthModule } from '../auth/auth.module';
import { CompanyModule } from '../company/company.module';
import { MailModule } from '../mail/mail.module';
import { DataExportProcessor } from './data-export.processor';
import { DATA_EXPORT_QUEUE } from './me.constants';
import { MeController } from './me.controller';
import { MeService } from './me.service';

@Module({
  imports: [BullModule.registerQueue({ name: DATA_EXPORT_QUEUE }), AuthModule, MailModule, CompanyModule],
  controllers: [MeController],
  providers: [MeService, DataExportProcessor],
})
export class MeModule {}
