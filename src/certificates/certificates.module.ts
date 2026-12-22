import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { JwtModule } from '@nestjs/jwt';
import { CompanyModule } from '../company/company.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CertificatesController } from './certificates.controller';
import { CertificatesService } from './certificates.service';

@Module({
  imports: [CaslModule, MailModule, NotificationsModule, CompanyModule, JwtModule.register({})],
  controllers: [CertificatesController],
  providers: [CertificatesService],
  exports: [CertificatesService],
})
export class CertificatesModule {}
