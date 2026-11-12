import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CaslModule } from '../casl/casl.module';
import { CoursesModule } from '../courses/courses.module';
import { AiController } from './ai.controller';
import { AiDraftController } from './ai-draft.controller';
import { AiDraftService } from './ai-draft.service';
import { AiAttachmentsService } from './ai-attachments.service';
import { LlmService } from './llm.service';
import { AiUsageService } from './ai-usage.service';
import { AiOutlineProcessor } from './ai-outline.processor';
import { AI_OUTLINE_QUEUE } from './ai.constants';

@Module({
  imports: [BullModule.registerQueue({ name: AI_OUTLINE_QUEUE }), CaslModule, CoursesModule],
  controllers: [AiController, AiDraftController],
  providers: [LlmService, AiUsageService, AiOutlineProcessor, AiDraftService, AiAttachmentsService],
})
export class AiModule {}
