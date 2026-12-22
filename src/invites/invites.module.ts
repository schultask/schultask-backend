import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CaslModule } from '../casl/casl.module';
import { CompanyModule } from '../company/company.module';
import { MailModule } from '../mail/mail.module';
import { InvitesController } from './invites.controller';
import { InvitesService } from './invites.service';
import { InvitesImportService } from './invites-import.service';

@Module({
  imports: [AuthModule, CaslModule, MailModule, CompanyModule],
  controllers: [InvitesController],
  providers: [InvitesService, InvitesImportService],
})
export class InvitesModule {}
