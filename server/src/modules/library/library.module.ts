import { Module } from '@nestjs/common'
import { FilesModule } from '../files/files.module'
import { ClassAccessModule } from '../class-access/class-access.module'
import { LibraryController } from './library.controller'
import { LibraryService } from './library.service'

@Module({
  imports: [FilesModule, ClassAccessModule],
  controllers: [LibraryController],
  providers: [LibraryService],
})
export class LibraryModule {}
