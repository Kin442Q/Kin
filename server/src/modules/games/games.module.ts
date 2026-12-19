import { Module } from '@nestjs/common'
import { ClassAccessModule } from '../class-access/class-access.module'
import { GamesController } from './games.controller'
import { GamesService } from './games.service'

@Module({
  imports: [ClassAccessModule],
  controllers: [GamesController],
  providers: [GamesService],
})
export class GamesModule {}
