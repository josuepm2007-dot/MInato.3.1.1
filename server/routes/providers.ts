import { Router } from 'express';
import { redactSecrets } from '../cryptoVault.ts';
import { normalizeProviderOrigin } from '../netGuard.ts';
import { PROVIDER_PRESETS, type ProviderRegistry } from '../providers.ts';
import type { StudioStore } from '../studioStore.ts';
import type { ProviderType } from '../types.ts';
import {
  parseWithSchema,
  providerKeysAddSchema,
  providerKeyUpdateSchema,
  providerModelsSchema,
  providerRotateKeySchema,
  providerSyncSchema,
  providerTestSchema,
  providerUpsertSchema,
  resilienceBudgetSchema,
} from '../validation.ts';

export function applyClientProviderConfig(
  providers: ProviderRegistry,
  raw: unknown
): void {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as Record<string, unknown>;
  const name = String(item.name || '').trim();
  const url = String(item.url || '').trim();
  const model = String(item.model || '').trim();
  if (!name || !url || !model) return;
  const existing = providers.get(name);
  let domainChanged = false;
  if (existing) {
    try {
      domainChanged =
        normalizeProviderOrigin(url) !== normalizeProviderOrigin(existing.url);
    } catch {
      domainChanged = true;
    }
  }
  const suppliedKey = typeof item.key === 'string' ? item.key : '';
  providers.upsert(name, {
    oldName: name,
    type: (typeof item.type === 'string' ? item.type : 'auto') as ProviderType,
    url,
    model,
    key: suppliedKey,
    backupKeys:
      domainChanged && !suppliedKey
        ? []
        : Array.isArray(item.backupKeys)
          ? item.backupKeys
          : undefined,
    keepExistingKey: !domainChanged && (!suppliedKey || typeof item.key !== 'string'),
    enabled: item.enabled !== false,
    priority: Number(item.priority || 100),
  });
}

export function createProvidersRouter(
  providers: ProviderRegistry,
  studioStore?: StudioStore
): Router {
  const router = Router();
  let activeOwnerUid: string | null = null;

  router.get('/', (_req, res) => {
    res.json({
      providers: providers.listPublic(),
      available: providers.availableProviders(),
      presets: PROVIDER_PRESETS,
    });
  });

  router.get('/resilience', (_req, res) => {
    res.json(providers.getResilienceOverview());
  });

  router.post('/:name/reset-health', (req, res) => {
    const provName = String(req.params.name || '').trim();
    const cfg = providers.get(provName);
    if (!cfg) {
      res.status(404).json({ error: `Proveedor "${provName}" no encontrado.` });
      return;
    }
    providers.resetProviderHealth(provName);
    res.json({
      ok: true,
      provider: provName,
      providers: providers.listPublic(),
      available: providers.availableProviders(),
      resilience: providers.getResilienceOverview(),
    });
  });

  router.post('/health-check', async (req, res) => {
    const body = (req.body || {}) as { names?: unknown };
    const requested = Array.isArray(body.names)
      ? body.names.map((n) => String(n || '').trim()).filter(Boolean)
      : providers.availableProviders();
    const results: Array<{
      provider: string;
      ok: boolean;
      latencyMs: number;
      resolvedModel?: string;
      error?: string;
    }> = [];
    for (const provName of requested.slice(0, 15)) {
      const cfg = providers.get(provName);
      if (!cfg || !cfg.enabled) continue;
      const started = Date.now();
      try {
        const probe = await providers.testConnection(provName, {
          type: cfg.type,
          url: cfg.url,
          model: cfg.model,
          useStoredKey: true,
        });
        results.push({
          provider: provName,
          ok: true,
          latencyMs: Date.now() - started,
          resolvedModel: probe.resolvedModel,
        });
      } catch (err: unknown) {
        results.push({
          provider: provName,
          ok: false,
          latencyMs: Date.now() - started,
          error: redactSecrets(err instanceof Error ? err.message : String(err)),
        });
      }
    }
    res.json({
      ok: results.every((r) => r.ok),
      checkedAt: new Date().toISOString(),
      results,
    });
  });

  router.patch('/resilience/budget', (req, res) => {
    try {
      const parsed = parseWithSchema(resilienceBudgetSchema, req.body || {});
      const budget = providers.updateResilienceBudget(parsed);
      res.json({
        ok: true,
        budget,
        resilience: providers.getResilienceOverview(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.get('/catalog', (req, res) => {
    const queryFree = req.query.freeOnly;
    const freeModeOnly =
      queryFree === 'false'
        ? false
        : queryFree === 'true'
          ? true
          : (studioStore?.getSettings().freeModeOnly ?? true);
    res.json({
      models: providers.listModelCatalog(freeModeOnly),
      freeModeOnly,
    });
  });

  router.post('/discover', async (req, res) => {
    try {
      const name = String(req.body?.name || '').trim();
      if (!name) {
        res.status(400).json({ error: 'Indica el nombre del proveedor.' });
        return;
      }
      const models = await providers.discoverModelsForProvider(name);
      const freeModeOnly = studioStore?.getSettings().freeModeOnly ?? true;
      res.json({
        provider: name,
        models,
        catalog: providers.listModelCatalog(freeModeOnly),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post('/', (req, res) => {
    try {
      const parsed = parseWithSchema(providerUpsertSchema, req.body || {});
      providers.upsert(parsed.name, {
        oldName: parsed.oldName,
        type: parsed.type,
        url: parsed.url,
        model: parsed.model,
        key: parsed.key,
        backupKeys: parsed.backupKeys?.map((b, i) => ({
          id: b.id,
          label: b.label || `Respaldo ${i + 1}`,
          key: b.key,
          exhausted: Boolean(b.exhausted),
          enabled: b.enabled !== false,
          priority: b.priority,
          weight: b.weight,
        })),
        keepExistingKey: Boolean(parsed.keepExistingKey),
        enabled: parsed.enabled !== false,
        priority: Number(parsed.priority || 100),
      });
      res.json({
        providers: providers.listPublic(),
        available: providers.availableProviders(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post('/sync', (req, res) => {
    try {
      const parsed = parseWithSchema(providerSyncSchema, req.body || {});
      const incomingOwner = parsed.ownerUid?.trim() || null;
      if (
        parsed.clearSession ||
        (incomingOwner && activeOwnerUid && activeOwnerUid !== incomingOwner)
      ) {
        providers.clearUserSessionCredentials();
      }
      if (incomingOwner) {
        activeOwnerUid = incomingOwner;
      }
      for (const item of parsed.providers) {
        applyClientProviderConfig(providers, item);
      }
      res.json({
        providers: providers.listPublic(),
        available: providers.availableProviders(),
        bootId: res.getHeader('X-Minato-Boot-Id') || undefined,
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  router.post('/rotate-key', (req, res) => {
    try {
      const parsed = parseWithSchema(providerRotateKeySchema, req.body || {});
      const rotated = providers.rotateKey(parsed.name, {
        newKey: parsed.newKey,
        backupIndex: parsed.backupIndex,
        label: parsed.label,
        archiveOldKey: parsed.archiveOldKey !== false,
        markOldExhausted: Boolean(parsed.markOldExhausted),
        reactivateBackupIndex: parsed.reactivateBackupIndex,
        deleteBackupIndex: parsed.deleteBackupIndex,
      });
      res.json({
        ok: true,
        rotated,
        providers: providers.listPublic(),
        available: providers.availableProviders(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post('/:name/keys', (req, res) => {
    try {
      const parsed = parseWithSchema(providerKeysAddSchema, req.body || {});
      const provider = providers.addProviderKeys(req.params.name, parsed.keys);
      res.json({
        ok: true,
        provider,
        providers: providers.listPublic(),
        available: providers.availableProviders(),
        resilience: providers.getResilienceOverview(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.patch('/:name/keys/:keyId', (req, res) => {
    try {
      const parsed = parseWithSchema(providerKeyUpdateSchema, req.body || {});
      const provider = providers.updateProviderKey(
        req.params.name,
        req.params.keyId,
        parsed
      );
      res.json({
        ok: true,
        provider,
        providers: providers.listPublic(),
        available: providers.availableProviders(),
        resilience: providers.getResilienceOverview(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.delete('/:name/keys/:keyId', (req, res) => {
    try {
      const provider = providers.deleteProviderKey(
        req.params.name,
        req.params.keyId
      );
      res.json({
        ok: true,
        provider,
        providers: providers.listPublic(),
        available: providers.availableProviders(),
        resilience: providers.getResilienceOverview(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post('/:name/keys/:keyId/test', async (req, res) => {
    try {
      const result = await providers.testProviderKey(
        req.params.name,
        req.params.keyId
      );
      res.json({
        ...result,
        providers: providers.listPublic(),
        available: providers.availableProviders(),
        resilience: providers.getResilienceOverview(),
      });
    } catch (err: unknown) {
      res.status(400).json({
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  router.delete('/:name', (req, res) => {
    const ok = providers.delete(req.params.name);
    if (!ok) {
      res.status(404).json({ error: 'Proveedor no encontrado.' });
      return;
    }
    res.json({
      providers: providers.listPublic(),
      available: providers.availableProviders(),
    });
  });

  router.post('/test', async (req, res) => {
    try {
      const parsed = parseWithSchema(providerTestSchema, req.body || {});
      const { response, resolvedModel } = await providers.testConnection(
        parsed.name || 'custom',
        {
          type: parsed.type,
          url: parsed.url,
          model: parsed.model,
          key: parsed.key,
          useStoredKey: Boolean(parsed.useStoredKey),
        }
      );
      const fallbackNote =
        resolvedModel && resolvedModel !== parsed.model
          ? ` (respaldo automático: "${parsed.model}" no estaba disponible y se usó "${resolvedModel}")`
          : '';
      res.json({
        ok: true,
        resolvedModel,
        message: `Conexión correcta${fallbackNote}.\nRespuesta: ${response}`,
      });
    } catch (err: unknown) {
      res.status(400).json({
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
    }
  });

  router.post('/models', async (req, res) => {
    try {
      const parsed = parseWithSchema(providerModelsSchema, req.body || {});
      const models = await providers.listAvailableModels(
        parsed.name || 'custom',
        {
          type: parsed.type,
          url: parsed.url,
          key: parsed.key,
          useStoredKey: Boolean(parsed.useStoredKey),
        }
      );
      res.json({ models });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return router;
}
