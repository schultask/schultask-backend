import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { CHAT_TOOL_IDS, ChatToolId } from '../agent/chat-tools';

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

  // The tools the author switched on in the chat's "+" menu. Each also needs its company switch.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CHAT_TOOL_IDS.length)
  @IsIn(CHAT_TOOL_IDS, { each: true })
  tools?: ChatToolId[];
}
