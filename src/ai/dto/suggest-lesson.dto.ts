import { IsIn } from 'class-validator';
import type { SuggestAction } from '../llm.service';

export class SuggestLessonDto {
  @IsIn(['shorten', 'add_example', 'simplify', 'translate_de'])
  action!: SuggestAction;
}
