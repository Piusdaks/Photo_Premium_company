// content.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContentItem, ContentLevel } from './content.entity';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';
import { AccessModule } from '../access/access.module';

@Module({
  imports: [TypeOrmModule.forFeature([ContentItem, ContentLevel]), AccessModule],
  controllers: [ContentController],
  providers: [ContentService],
  exports: [ContentService],
})
export class ContentModule {}

// ============================================================
// content.service.ts
// ============================================================
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

@Injectable()
class ContentService {
  constructor(
    @InjectRepository(ContentItem) private contentRepo: Repository<ContentItem>,
    @InjectRepository(ContentLevel) private levelRepo: Repository<ContentLevel>,
  ) {}

  findAll(tier?: string) {
    const where: any = { isActive: true };
    if (tier) where.tier = tier;
    return this.contentRepo.find({ where, order: { createdAt: 'DESC' } });
  }

  async findOne(id: string) {
    const content = await this.contentRepo.findOne({ where: { id, isActive: true } });
    if (!content) throw new NotFoundException('Content not found');
    return content;
  }

  async findLevel(levelId: string) {
    const level = await this.levelRepo.findOne({ where: { id: levelId, isActive: true } });
    if (!level) throw new NotFoundException('Level not found');
    return level;
  }

  async create(data: {
    title: string; description: string; tier: string;
    levels: Array<{ levelNumber: number; name: string; description: string; price: number; mediaUrl?: string }>;
  }) {
    const content = this.contentRepo.create({
      title: data.title,
      description: data.description,
      tier: data.tier as any,
      levels: data.levels.map((l) => this.levelRepo.create(l)),
    });
    return this.contentRepo.save(content);
  }

  async update(id: string, data: Partial<ContentItem>) {
    await this.findOne(id);
    await this.contentRepo.update(id, data);
    return this.findOne(id);
  }

  async softDelete(id: string) {
    await this.findOne(id);
    await this.contentRepo.update(id, { isActive: false });
  }
}

// ============================================================
// content.controller.ts
// ============================================================
import {
  Controller, Get, Post, Patch, Delete,
  Body, Param, Query, UseGuards, Request,
} from '@nestjs/common';
import { IsString, IsNumber, IsArray, IsOptional, ValidateNested, IsEnum } from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard, Roles } from '../auth/jwt-auth.guard';
import { AccessService } from '../access/access.service';
import { ContentTier } from './content.entity';

class CreateLevelDto {
  @IsNumber() levelNumber: number;
  @IsString() name: string;
  @IsString() @IsOptional() description?: string;
  @IsNumber() price: number;
  @IsString() @IsOptional() mediaUrl?: string;
}

class CreateContentDto {
  @IsString() title: string;
  @IsString() @IsOptional() description?: string;
  @IsEnum(ContentTier) tier: ContentTier;
  @IsArray() @ValidateNested({ each: true }) @Type(() => CreateLevelDto) levels: CreateLevelDto[];
}

@Controller('content')
export class ContentController {
  constructor(
    private contentService: ContentService,
    private accessService: AccessService,
  ) {}

  // Public — anyone can browse content metadata
  @Get()
  findAll(@Query('tier') tier?: string) {
    return this.contentService.findAll(tier);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.contentService.findOne(id);
  }

  // Protected — check access before returning media URL
  @Get(':contentId/levels/:levelId/media')
  @UseGuards(JwtAuthGuard)
  async getMedia(
    @Param('contentId') contentId: string,
    @Param('levelId') levelId: string,
    @Request() req,
  ) {
    // This checks access and returns a signed URL (or the URL from DB)
    const hasAccess = await this.accessService.checkAccess(req.user.id, contentId, levelId);
    if (!hasAccess) {
      return { error: 'Access denied. Purchase this level to continue.' };
    }
    const level = await this.contentService.findLevel(levelId);
    // In production: generate a signed S3/R2 URL here (expires in ~15 min)
    // const signedUrl = await this.s3Service.getSignedUrl(level.mediaUrl);
    return { mediaUrl: level.mediaUrl };
  }

  // Admin only
  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  create(@Body() dto: CreateContentDto) {
    return this.contentService.create(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  update(@Param('id') id: string, @Body() dto: Partial<CreateContentDto>) {
    return this.contentService.update(id, dto as any);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  remove(@Param('id') id: string) {
    return this.contentService.softDelete(id);
  }
}

export { ContentService };
export { ContentController };