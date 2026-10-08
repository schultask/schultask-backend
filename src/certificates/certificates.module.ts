import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { MailModule } from '../mail/mail.module';
import { CertificatesController } from './certificates.controller';
import { CertificatesService } from './certificates.service';

@Module({
  imports: [CaslModule, MailModule],
  controllers: [CertificatesController],
  providers: [CertificatesService],
  exports: [CertificatesService],
})
export class CertificatesModule {}
