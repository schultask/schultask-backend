import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PeopleService } from './people.service';
import { AuthModule } from '../auth/auth.module';
import { CaslModule } from '../casl/casl.module';
import { CompanyModule } from '../company/company.module';

@Module({
  imports: [CaslModule, CompanyModule, AuthModule],
  controllers: [UsersController],
  providers: [UsersService, PeopleService],
  exports: [PeopleService],
})
export class UsersModule {}
