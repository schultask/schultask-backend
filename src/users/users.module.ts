import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PeopleService } from './people.service';
import { CaslModule } from '../casl/casl.module';

@Module({
  imports: [CaslModule],
  controllers: [UsersController],
  providers: [UsersService, PeopleService],
})
export class UsersModule {}
