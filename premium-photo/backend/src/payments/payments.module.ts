// webhooks.module.ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { PaymentsModule } from '../payments/payments.module';
import { AccessModule } from '../access/access.module';
import { ContentModule } from '../content/content.module';

@Module({
  imports: [ConfigModule, PaymentsModule, AccessModule, ContentModule],
  controllers: [WebhooksController],
  providers: [WebhooksService],
})
export class WebhooksModule {}

// ============================================================
// webhooks.service.ts
// ============================================================
import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { PaymentsService } from '../payments/payments.module';
import { AccessService } from '../access/access.module';
import { ContentService } from '../content/content.module';
import { PaymentGateway } from '../payments/purchase.entity';
import { TIER_MAX_HOURS } from '../content/content.entity';
import * as crypto from 'crypto';

@Injectable()
export class WebhooksService {
  private stripe: Stripe;
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private config: ConfigService,
    private paymentsService: PaymentsService,
    private accessService: AccessService,
    private contentService: ContentService,
  ) {
    this.stripe = new Stripe(this.config.get('STRIPE_SECRET_KEY', ''), {
      apiVersion: '2024-04-10',
    });
  }

  // ─── STRIPE WEBHOOK ─────────────────────────────────────────
  async handleStripeWebhook(rawBody: Buffer, signature: string) {
    const webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET');
    let event: Stripe.Event;

    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    } catch (err) {
      this.logger.error('Stripe webhook signature verification failed', err.message);
      throw new BadRequestException('Invalid Stripe webhook signature');
    }

    await this.paymentsService.logWebhookEvent(
      PaymentGateway.STRIPE, event.type, event.id, event.data.object,
    );

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.payment_status === 'paid') {
        await this.fulfillAccess(
          session.metadata.purchaseId,
          session.metadata.userId,
          session.metadata.contentId,
          session.metadata.levelId,
          session.id,
        );
      }
    }

    if (event.type === 'payment_intent.payment_failed') {
      this.logger.warn('Payment failed for session: ' + event.id);
    }

    return { received: true };
  }

  // ─── BINANCE WEBHOOK ────────────────────────────────────────
  async handleBinanceWebhook(payload: any, signature: string) {
    // Verify Binance signature
    const apiSecret = this.config.get('BINANCE_API_SECRET', '');
    const expectedSig = this.computeBinanceSignature(payload, apiSecret);
    if (signature !== expectedSig) {
      this.logger.error('Binance webhook signature mismatch');
      throw new BadRequestException('Invalid Binance webhook signature');
    }

    await this.paymentsService.logWebhookEvent(
      PaymentGateway.BINANCE, payload.bizType, payload.bizId, payload,
    );

    if (payload.bizStatus === 'PAY_SUCCESS') {
      const purchaseId = payload.data?.merchantTradeNo;
      const purchase = await this.paymentsService.confirmPurchase(purchaseId, payload.bizId);
      const content = await this.contentService.findOne(purchase.content.id as string);

      await this.accessService.grantAccess({
        userId: purchase.user.id as string,
        contentId: purchase.content.id as string,
        levelId: purchase.level.id as string,
        purchaseId,
        maxHours: TIER_MAX_HOURS[content.tier],
      });

      this.logger.log(`Binance: Access granted — purchase ${purchaseId}`);
    }

    return { returnCode: 'SUCCESS', returnMessage: null };
  }

  // Core fulfillment logic — called after any successful payment
  private async fulfillAccess(
    purchaseId: string,
    userId: string,
    contentId: string,
    levelId: string,
    externalId: string,
  ) {
    try {
      const purchase = await this.paymentsService.confirmPurchase(purchaseId, externalId);
      const content = await this.contentService.findOne(contentId);
      const maxHours = TIER_MAX_HOURS[content.tier];

      await this.accessService.grantAccess({
        userId,
        contentId,
        levelId,
        purchaseId,
        maxHours,
      });

      this.logger.log(
        `Access granted: user=${userId} content=${contentId} level=${levelId} expires=${maxHours}h`,
      );
    } catch (err) {
      this.logger.error(`Failed to fulfill access for purchase ${purchaseId}`, err.stack);
    }
  }

  private computeBinanceSignature(payload: any, secret: string): string {
    // Binance uses HMAC-SHA512 over the full payload string
    const payloadStr = JSON.stringify(payload);
    return crypto.createHmac('sha512', secret).update(payloadStr).digest('hex').toUpperCase();
  }
}

// ============================================================
// webhooks.controller.ts
// ============================================================
import {
  Controller, Post, Headers, Req, RawBodyRequest, HttpCode,
} from '@nestjs/common';
import { Request } from 'express';

@Controller('webhooks')
export class WebhooksController {
  constructor(private webhooksService: WebhooksService) {}

  /**
   * POST /api/webhooks/stripe
   * Must receive raw body — NestJS rawBody:true in main.ts
   * Configure in Stripe Dashboard → Webhooks
   * Events to listen for: checkout.session.completed
   */
  @Post('stripe')
  @HttpCode(200)
  stripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string,
  ) {
    return this.webhooksService.handleStripeWebhook(req.rawBody, signature);
  }

  /**
   * POST /api/webhooks/binance
   * Configure in Binance Pay Dashboard as the Notify URL
   */
  @Post('binance')
  @HttpCode(200)
  binanceWebhook(
    @Req() req: Request,
    @Headers('BinancePay-Signature') signature: string,
  ) {
    return this.webhooksService.handleBinanceWebhook(req.body, signature);
  }
}

export { WebhooksService };
export { WebhooksController };