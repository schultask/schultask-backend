import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CaslModule } from '../casl/casl.module';
import { MailModule } from '../mail/mail.module';
import { COMPANY_DATA_QUEUE } from './company-data.constants';
import { CompanyDataProcessor } from './company-data.processor';
import { CompanyDataService } from './company-data.service';
import { BillingService } from './billing.service';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';
import { NamedResultsService } from './named-results.service';

@Module({
  imports: [CaslModule, MailModule, BullModule.registerQueue({ name: COMPANY_DATA_QUEUE })],
  controllers: [CompanyController],
  providers: [CompanyService, BillingService, NamedResultsService, CompanyDataService, CompanyDataProcessor],
  exports: [CompanyService, NamedResultsService],
})
export class CompanyModule {}
