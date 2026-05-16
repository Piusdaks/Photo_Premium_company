// admin.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/user.entity';
import { Purchase, PaymentEvent } from '../payments/purchase.entity';
import { UserAccess } from '../access/user-access.entity';
import { ContentModule } from '../content/content.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Purchase, PaymentEvent, UserAccess]),
    ContentModule,
  ],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}

// ============================================================
// admin.service.ts
// ============================================================
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

@Injectable()
export class AdminService {
  constructor(
    @InjectRepository(User) private usersRepo: Repository<User>,
    @InjectRepository(Purchase) private purchasesRepo: Repository<Purchase>,
    @InjectRepository(UserAccess) private accessRepo: Repository<UserAccess>,
  ) {}

  async getDashboardStats() {
    const [totalUsers, totalPurchases, activeAccess] = await Promise.all([
      this.usersRepo.count(),
      this.purchasesRepo.count({ where: { status: 'confirmed' as any } }),
      this.accessRepo
        .createQueryBuilder('a')
        .where('a.expiresAt > :now AND a.isActive = true', { now: new Date() })
        .getCount(),
    ]);

    const revenueResult = await this.purchasesRepo
      .createQueryBuilder('p')
      .select('SUM(p.amount)', 'total')
      .where("p.status = 'confirmed'")
      .getRawOne();

    return {
      totalUsers,
      totalPurchases,
      activeAccess,
      totalRevenue: parseFloat(revenueResult?.total || '0'),
    };
  }

  getAllUsers() {
    return this.usersRepo.find({ order: { createdAt: 'DESC' } });
  }

  async disableUser(userId: string) {
    await this.usersRepo.update(userId, { isActive: false });
    return { success: true };
  }

  async enableUser(userId: string) {
    await this.usersRepo.update(userId, { isActive: true });
    return { success: true };
  }

  getAllPurchases() {
    return this.purchasesRepo.find({
      relations: ['user', 'content', 'level'],
      order: { createdAt: 'DESC' },
    });
  }

  getRevenueByTier() {
    return this.purchasesRepo
      .createQueryBuilder('p')
      .leftJoin('p.content', 'c')
      .select('c.tier', 'tier')
      .addSelect('SUM(p.amount)', 'revenue')
      .addSelect('COUNT(p.id)', 'count')
      .where("p.status = 'confirmed'")
      .groupBy('c.tier')
      .getRawMany();
  }
}

// ============================================================
// admin.controller.ts
// ============================================================
import {
  Controller, Get, Patch, Param, UseGuards, Delete,
  Body, Post,
} from '@nestjs/common';
import { JwtAuthGuard, RolesGuard, Roles } from '../auth/jwt-auth.guard';
import { ContentService } from '../content/content.module';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(
    private adminService: AdminService,
    private contentService: ContentService,
  ) {}

  @Get('stats')
  getStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('users')
  getUsers() {
    return this.adminService.getAllUsers();
  }

  @Patch('users/:id/disable')
  disableUser(@Param('id') id: string) {
    return this.adminService.disableUser(id);
  }

  @Patch('users/:id/enable')
  enableUser(@Param('id') id: string) {
    return this.adminService.enableUser(id);
  }

  @Get('purchases')
  getPurchases() {
    return this.adminService.getAllPurchases();
  }

  @Get('revenue/by-tier')
  getRevenueByTier() {
    return this.adminService.getRevenueByTier();
  }
}

export { AdminService };
export { AdminController };