import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { MailModule } from '../mail/mail.module';
import { BillingService } from './billing.service';
import { CompanyController } from './company.controller';
import { CompanyService } from './company.service';

@Module({
  imports: [CaslModule, MailModule],
  controllers: [CompanyController],
  providers: [CompanyService, BillingService],
  exports: [CompanyService],
})
export class CompanyModule {}
