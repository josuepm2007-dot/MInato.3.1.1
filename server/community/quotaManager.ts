import crypto from 'node:crypto';
import type express from 'express';
import { isLocalLoopbackUrl } from '../netGuard.ts';
import type { ProviderRegistry } from '../providers.ts';
import { parseCookies, SESSION_COOKIE_NAME } from '../security.ts';

export interface CommunityQuotaConfig {
  dailySharedRequestsLimit: number;
  minuteSharedRequestsLimit: number;
}

export interface CommunityQuotaCheckResult {
  allowed: boolean;
  tier: 'byok' | 'local' | 'community_shared';
  providerName: string;
  usedToday: number;
  dailyLimit: number;
  remainingDaily: number;
  usedLastMinute: number;
  minuteLimit: number;
  remainingMinute: number;
  reason?: string;
}

export interface CommunityQuotaSnapshot {
  generatedAt: string;
  actorTier: 'byok' | 'community_shared';
  limits: CommunityQuotaConfig;
  actorUsage: {
    usedToday: number;
    remainingDaily: number;
    usedLastMinute: number;
    remainingMinute: number;
  };
  sharedProviders: string[];
  byokProviders: string[];
  localProviders: string[];
  guidance: string;
}

interface ActorBucket {
  dayKey: string;
  dayCount: number;
  minuteTimestamps: number[];
}

export class CommunityQuotaManager {
  private readonly buckets = new Map<string, ActorBucket>();
  private config: CommunityQuotaConfig;

  constructor(config?: Partial<CommunityQuotaConfig>) {
    const envDaily = Number(process.env.MINATO_COMMUNITY_DAILY_LIMIT || 0);
    const envMinute = Number(process.env.MINATO_COMMUNITY_RPM || 0);
    this.config = {
      dailySharedRequestsLimit:
        config?.dailySharedRequestsLimit ??
        (Number.isFinite(envDaily) && envDaily > 0 ? envDaily : 80),
      minuteSharedRequestsLimit:
        config?.minuteSharedRequestsLimit ??
        (Number.isFinite(envMinute) && envMinute > 0 ? envMinute : 12),
    };
  }

  resolveActorKey(req: express.Request): string {
    const cookies = parseCookies(req);
    const token =
      String(req.headers['x-minato-session'] || '').trim() ||
      cookies[SESSION_COOKIE_NAME] ||
      '';
    const rawIdentity = token || String(req.ip || req.socket?.remoteAddress || 'local');
    return crypto
      .createHash('sha256')
      .update(rawIdentity)
      .digest('hex')
      .slice(0, 16);
  }

  classifyProviderAccess(
    providerName: string | undefined,
    providers: ProviderRegistry
  ): 'byok' | 'local' | 'community_shared' {
    if (!providerName) {
      const firstAvail = providers.availableProviders()[0];
      if (!firstAvail) return 'community_shared';
      return this.classifyProviderAccess(firstAvail, providers);
    }
    const cfg = providers.get(providerName);
    if (!cfg) return 'community_shared';
    if (cfg.type === 'ollama' || isLocalLoopbackUrl(cfg.url)) {
      return 'local';
    }
    const pub = providers.listPublic().find((p) => p.name === providerName);
    if (pub?.source === 'session' && pub.hasKey) {
      return 'byok';
    }
    return 'community_shared';
  }

  private getOrCreateBucket(actorKey: string, now = Date.now()): ActorBucket {
    const dayKey = new Date(now).toISOString().slice(0, 10);
    let bucket = this.buckets.get(actorKey);
    if (!bucket || bucket.dayKey !== dayKey) {
      bucket = { dayKey, dayCount: 0, minuteTimestamps: [] };
      this.buckets.set(actorKey, bucket);
    }
    const cutoff = now - 60_000;
    bucket.minuteTimestamps = bucket.minuteTimestamps.filter((ts) => ts >= cutoff);
    if (this.buckets.size > 500) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey && oldestKey !== actorKey) {
        this.buckets.delete(oldestKey);
      }
    }
    return bucket;
  }

  checkAndConsume(
    actorKey: string,
    providerName: string | undefined,
    providers: ProviderRegistry,
    units = 1
  ): CommunityQuotaCheckResult {
    const tier = this.classifyProviderAccess(providerName, providers);
    const resolvedName = providerName || providers.availableProviders()[0] || 'default';
    const now = Date.now();
    const bucket = this.getOrCreateBucket(actorKey, now);

    if (tier !== 'community_shared') {
      return {
        allowed: true,
        tier,
        providerName: resolvedName,
        usedToday: bucket.dayCount,
        dailyLimit: this.config.dailySharedRequestsLimit,
        remainingDaily: Math.max(0, this.config.dailySharedRequestsLimit - bucket.dayCount),
        usedLastMinute: bucket.minuteTimestamps.length,
        minuteLimit: this.config.minuteSharedRequestsLimit,
        remainingMinute: Math.max(
          0,
          this.config.minuteSharedRequestsLimit - bucket.minuteTimestamps.length
        ),
      };
    }

    const safeUnits = Math.max(1, Math.min(10, Math.round(units)));
    if (bucket.dayCount + safeUnits > this.config.dailySharedRequestsLimit) {
      return {
        allowed: false,
        tier,
        providerName: resolvedName,
        usedToday: bucket.dayCount,
        dailyLimit: this.config.dailySharedRequestsLimit,
        remainingDaily: Math.max(0, this.config.dailySharedRequestsLimit - bucket.dayCount),
        usedLastMinute: bucket.minuteTimestamps.length,
        minuteLimit: this.config.minuteSharedRequestsLimit,
        remainingMinute: Math.max(
          0,
          this.config.minuteSharedRequestsLimit - bucket.minuteTimestamps.length
        ),
        reason: `Límite diario comunitario alcanzado (${this.config.dailySharedRequestsLimit} solicitudes/día en recursos compartidos). Agrega tu propia API Key gratuita en Proveedores para operar sin límite comunitario.`,
      };
    }

    if (bucket.minuteTimestamps.length + safeUnits > this.config.minuteSharedRequestsLimit) {
      return {
        allowed: false,
        tier,
        providerName: resolvedName,
        usedToday: bucket.dayCount,
        dailyLimit: this.config.dailySharedRequestsLimit,
        remainingDaily: Math.max(0, this.config.dailySharedRequestsLimit - bucket.dayCount),
        usedLastMinute: bucket.minuteTimestamps.length,
        minuteLimit: this.config.minuteSharedRequestsLimit,
        remainingMinute: Math.max(
          0,
          this.config.minuteSharedRequestsLimit - bucket.minuteTimestamps.length
        ),
        reason: `Límite por minuto de acceso comunitario (${this.config.minuteSharedRequestsLimit} req/min). Espera unos segundos o configura tu API Key propia en Proveedores.`,
      };
    }

    bucket.dayCount += safeUnits;
    for (let i = 0; i < safeUnits; i++) {
      bucket.minuteTimestamps.push(now);
    }

    return {
      allowed: true,
      tier,
      providerName: resolvedName,
      usedToday: bucket.dayCount,
      dailyLimit: this.config.dailySharedRequestsLimit,
      remainingDaily: Math.max(0, this.config.dailySharedRequestsLimit - bucket.dayCount),
      usedLastMinute: bucket.minuteTimestamps.length,
      minuteLimit: this.config.minuteSharedRequestsLimit,
      remainingMinute: Math.max(
        0,
        this.config.minuteSharedRequestsLimit - bucket.minuteTimestamps.length
      ),
    };
  }

  getStatusSnapshot(actorKey: string, providers: ProviderRegistry): CommunityQuotaSnapshot {
    const bucket = this.getOrCreateBucket(actorKey);
    const pubList = providers.listPublic();
    const availableSet = new Set(providers.availableProviders());
    const sharedProviders: string[] = [];
    const byokProviders: string[] = [];
    const localProviders: string[] = [];

    for (const p of pubList) {
      if (!availableSet.has(p.name)) continue;
      const tier = this.classifyProviderAccess(p.name, providers);
      if (tier === 'byok') byokProviders.push(p.name);
      else if (tier === 'local') localProviders.push(p.name);
      else sharedProviders.push(p.name);
    }

    return {
      generatedAt: new Date().toISOString(),
      actorTier: byokProviders.length > 0 ? 'byok' : 'community_shared',
      limits: { ...this.config },
      actorUsage: {
        usedToday: bucket.dayCount,
        remainingDaily: Math.max(0, this.config.dailySharedRequestsLimit - bucket.dayCount),
        usedLastMinute: bucket.minuteTimestamps.length,
        remainingMinute: Math.max(
          0,
          this.config.minuteSharedRequestsLimit - bucket.minuteTimestamps.length
        ),
      },
      sharedProviders,
      byokProviders,
      localProviders,
      guidance:
        byokProviders.length > 0
          ? 'Tienes claves propias (BYOK) activas en tu sesión/Firebase privado; las llamadas BYOK y modelos locales no consumen cuota comunitaria.'
          : 'Operando con acceso comunitario compartido (resguardado por cuota por sesión). Puedes añadir tu propia API Key gratuita en Proveedores o usar Ollama/LM Studio local.',
    };
  }
}
