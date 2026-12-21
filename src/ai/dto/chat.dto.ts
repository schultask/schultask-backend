import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';

export class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(8000)
  content!: string;
}

// Stateless — the whole transcript is sent every call (see
// AiController.chat's comment). No courseId: AI Authoring is a freeform
// interview before any course content exists yet, not a scoped write.
export class ChatDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages!: ChatMessageDto[];

  // The expert switches web search on for this message. It also needs the company switch.
  @IsOptional()
  @IsBoolean()
  webSearch?: boolean;
}
