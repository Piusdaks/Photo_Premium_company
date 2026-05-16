import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ContentModule } from './content/content.module';
import { TiersModule } from './tiers/tiers.module';
import { PaymentsModule } from './payments/payments.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { AccessModule } from './access/access.module';
import { AdminModule } from './admin/admin.module';

@Module({
  imports: [AuthModule, UsersModule, ContentModule, TiersModule, PaymentsModule, WebhooksModule, AccessModule, AdminModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
