import { Module } from '@nestjs/common';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { PixabayProvider } from './pixabay.provider';

@Module({
  imports: [CaslModule, CoursesModule],
  controllers: [ImagesController],
  providers: [ImagesService, PixabayProvider],
})
export class ImagesModule {}
