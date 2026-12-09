import { ApiProperty } from '@nestjs/swagger'
import { IsString, MaxLength, MinLength } from 'class-validator'

/** Подтверждение новой почты по одноразовой ссылке из письма. */
export class ConfirmEmailChangeDto {
  @ApiProperty({ description: 'Токен из ссылки письма' })
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  token!: string
}
