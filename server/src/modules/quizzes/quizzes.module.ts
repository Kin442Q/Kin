import { Module } from '@nestjs/common'
import { ClassAccessModule } from '../class-access/class-access.module'
import { QuizzesController } from './quizzes.controller'
import { QuizzesService } from './quizzes.service'

@Module({
  imports: [ClassAccessModule],
  controllers: [QuizzesController],
  providers: [QuizzesService],
})
export class QuizzesModule {}
