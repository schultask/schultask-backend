import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { AiController } from './ai.controller';
import { AiDraftController } from './ai-draft.controller';
import { AiDraftService } from './ai-draft.service';
import { AiAttachmentsService } from './ai-attachments.service';
import { OpenAiService } from './openai.service';
import { AiOutlineProcessor } from './ai-outline.processor';
import { AI_OUTLINE_QUEUE } from './ai.constants';

@Module({
  imports: [BullModule.registerQueue({ name: AI_OUTLINE_QUEUE }), CaslModule, CoursesModule],
  controllers: [AiController, AiDraftController],
  providers: [OpenAiService, AiOutlineProcessor, AiDraftService, AiAttachmentsService],
})
export class AiModule {}
