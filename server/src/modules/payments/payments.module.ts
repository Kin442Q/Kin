import { Module } from '@nestjs/common'
import { PaymentsService } from './payments.service'
import { PaymentsController } from './payments.controller'
import { PrismaModule } from '../../infrastructure/prisma/prisma.module'
import { ClassAccessModule } from '../class-access/class-access.module'

@Module({
  imports: [PrismaModule, ClassAccessModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
