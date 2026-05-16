// access.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserAccess } from './user-access.entity';
import { AccessService } from './access.service';
import { AccessController } from './access.controller';

@Module({
  imports: [TypeOrmModule.forFeature([UserAccess])],
  providers: [AccessService],
  controllers: [AccessController],
  exports: [AccessService],
})
export class AccessModule {}

// ============================================================
// access.service.ts — core access control logic
// ============================================================
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan } from 'typeorm';

@Injectable()
export class AccessService {
  constructor(
    @InjectRepository(UserAccess) private accessRepo: Repository<UserAccess>,
  ) {}

  // KEY METHOD: called before serving any protected content
  async checkAccess(userId: string, contentId: string, levelId: string): Promise<boolean> {
    const access = await this.accessRepo.findOne({
      where: {
        user: { id: userId },
        content: { id: contentId },
        level: { id: levelId },
        isActive: true,
        expiresAt: MoreThan(new Date()),
      },
    });
    return !!access;
  }

  // Get all active accesses for a user
  async getUserAccess(userId: string) {
    return this.accessRepo.find({
      where: {
        user: { id: userId },
        isActive: true,
        expiresAt: MoreThan(new Date()),
      },
      order: { expiresAt: 'ASC' },
    });
  }

  // Get all accesses (including expired) for dashboard
  async getUserAccessHistory(userId: string) {
    return this.accessRepo.find({
      where: { user: { id: userId } },
      order: { grantedAt: 'DESC' },
    });
  }

  // Called by webhook handlers to grant access after payment
  async grantAccess(data: {
    userId: string;
    contentId: string;
    levelId: string;
    purchaseId: string;
    maxHours: number;
  }) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + data.maxHours);

    // Deactivate any existing access for this level (re-purchase)
    await this.accessRepo.update(
      {
        user: { id: data.userId },
        content: { id: data.contentId },
        level: { id: data.levelId },
      },
      { isActive: false },
    );

    const access = this.accessRepo.create({
      user: { id: data.userId } as any,
      content: { id: data.contentId } as any,
      level: { id: data.levelId } as any,
      purchase: { id: data.purchaseId } as any,
      expiresAt,
      isActive: true,
    });
    return this.accessRepo.save(access);
  }

  // Cleanup job (run via cron or scheduled task)
  async expireOldAccess() {
    await this.accessRepo
      .createQueryBuilder()
      .update()
      .set({ isActive: false })
      .where('expiresAt < :now AND isActive = true', { now: new Date() })
      .execute();
  }
}

// ============================================================
// access.controller.ts
// ============================================================
import { Controller, Get, UseGuards, Request } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('user')
export class AccessController {
  constructor(private accessService: AccessService) {}

  @Get('access')
  @UseGuards(JwtAuthGuard)
  getMyAccess(@Request() req) {
    return this.accessService.getUserAccess(req.user.id);
  }

  @Get('access/history')
  @UseGuards(JwtAuthGuard)
  getAccessHistory(@Request() req) {
    return this.accessService.getUserAccessHistory(req.user.id);
  }
}

export { AccessService };
export { AccessController };