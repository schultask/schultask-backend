import { ArrayMinSize, IsArray, IsString } from 'class-validator';

// Shared by the module and lesson reorder endpoints: the full set of ids in
// their new order. Sending the whole order (not just a moved id + target
// index) means the service can set sortOrder = array index directly, with
// no dependency on what order the client's local state happened to be in.
export class ReorderDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  order!: string[];
}
