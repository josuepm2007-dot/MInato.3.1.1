# MINATO AI STUDIO 3.1

Entorno web multi-proveedor y multi-agente en **TypeScript, React, Vite y Express** para orquestar equipos de agentes de IA en paralelo, editar proyectos en tiempo real desde **Live Studio**, generar y analizar archivos multimodales y trabajar con garantías estrictas de seguridad local y en la nube.

## Novedades clave en 3.1

- **Seguridad reforzada:** servidor vinculado a `127.0.0.1` por defecto, tokens de sesión HMAC con expiración y revocación, validación estricta de `Origin`/`Host`, aislamiento de vistas previas de Live Studio con tokens temporales y CSP dedicada, cifrado AES-256-GCM para claves de proveedores, borrado automático de credenciales al cambiar el dominio del proveedor, protección SSRF/DNS-rebinding con verificación de redirecciones (`server/netGuard.ts`), lista blanca de subcomandos/flags en terminal controlada y git, auditoría estructurada (`/api/agent/audit`), verificación SHA-256 en backups y `allowWorkspaceWrite: false` por defecto en Chat Global.
- **Ecosistema Universal de 28+ Proveedores y Catálogo:** presets HTTPS verificados (Groq, Gemini, OpenRouter, NVIDIA NIM, Cohere, Pollinations, GitHub Models, Together AI, Fireworks AI, DeepInfra, Hyperbolic, Novita AI, Nebius AI, Mistral, SambaNova, Cerebras, SiliconFlow, Hugging Face, Scaleway, Cloudflare, DeepSeek, OpenAI, Anthropic, xAI, Perplexity, Alibaba Qwen, Moonshot Kimi y Ollama/LM Studio locales), clasificación por capacidades, scorecards (`/api/studio/scorecards`) y detección limpia de modelos/alias inválidos.
- **Motor de Rotación Inteligente (`KeyPoolManager`):** hasta 100 claves de respaldo por proveedor (sin límites artificiales de 5 claves), selección por disponibilidad, prioridad, peso, **Least Recently Used (LRU)**, latencia y cuota restante, cooldowns con `Retry-After`, circuit breakers y recuperación de salud no destructiva (`POST /api/providers/:name/reset-health`).
- **Orquestación Multi-Agente & Investigación Real:** Chat Global como motor universal con ordenación DAG, detección de contradicciones, búsqueda léxica real con fragmentos en documentos (`doc_search`), investigación web read-only segura contra SSRF (`web_fetch`) y guardia estricta de visión en `SmartModelRouter`.
- **Acceso Comunitario Sostenible y Multiusuario:** inicio de sesión directo con Google (Firebase Auth) con datos privados aislados por `ownerId == request.auth.uid`, y `CommunityQuotaManager` (`server/community/quotaManager.ts`) que separa acceso comunitario compartido (con límites diarios/minuto justos) de claves propias (BYOK) o modelos locales.
- **Sistema Formal de Extensiones y Plugins:** registro versionado con checksums SHA-256 (`server/engineering/extensions/registry.ts`) y gestión desde **Engineering Core → Extensiones**, con validación de esquema Zod, compatibilidad semver y permisos explícitos.
- **Memoria en 3 niveles + Recuperación semántica BM25:** niveles `short_term`, `project` y `long_term` con búsqueda BM25 ponderada por etiquetas, fijado y frescura (`/api/memory/search`).
- **Observabilidad visual y carga diferida:** gráficos SVG integrados, polling consciente de visibilidad de pestaña (`document.hidden`) y carga diferida con `React.lazy` + `Suspense`.

## Arquitectura del proyecto

```text
├── server.ts                         # Entrada Express (127.0.0.1 por defecto, helmet, CSP, /live-preview)
├── server/
│   ├── routes/
│   │   ├── chat.ts                   # Conversaciones, archivos, cuotas comunitarias y /api/chat/stream (SSE)
│   │   ├── globalChat.ts             # Orquestación multiagente universal en Chat Global
│   │   ├── liveStudio.ts             # Estado Live Studio, tokens de preview aislado y diff backups
│   │   ├── providers.ts              # Alta, prueba, health-check batch, reset-health y rotación multi-clave
│   │   ├── studio.ts                 # Settings, comunidad (/api/studio/community-quota), memoria BM25 y scorecards
│   │   ├── engineering.ts            # Workflows, skills, learning, quality gates, worktrees y /extensions
│   │   ├── workspace.ts              # Explorador, lectura/escritura atómica y restauración SHA-256
│   │   └── agent.ts                  # Coding Agent 2.0, terminal controlada y /api/agent/audit
│   ├── community/
│   │   └── quotaManager.ts           # Gestión justa de acceso comunitario vs BYOK y local
│   ├── capabilities/
│   │   ├── webResearch.ts            # Búsqueda por fragmentos en documentos + web_fetch SSRF-safe
│   │   └── toolRegistry.ts           # Capacidades extensibles y preflightchecks
│   ├── engineering/
│   │   └── extensions/registry.ts    # Registro formal de extensiones con manifiestos Zod y SHA-256
│   ├── resilience/
│   │   └── keyEngine.ts              # KeyPoolManager (LRU, pesos, circuit breakers, Retry-After)
│   ├── providers/
│   │   └── adapters.ts               # Adaptadores formales por proveedor + scorecards
│   ├── orchestrator/
│   │   ├── messageBus.ts             # Bus inter-agente y ordenación DAG
│   │   └── contradictions.ts         # Detección de contradicciones técnicas entre agentes
│   ├── providers.ts                  # Registro multi-proveedor (28+ presets), catálogo y cifrado en reposo
│   ├── cryptoVault.ts                # Cifrado AES-256-GCM para secretos almacenados
│   ├── netGuard.ts                   # Guardia SSRF, DNS rebinding, TLS y validación de redirecciones
│   ├── security.ts                   # Sesiones HMAC con TTL, validación Origin/Host y aprobaciones
│   ├── memoryEngine.ts               # Motor de 3 niveles y ranking BM25
│   ├── codeGraph.ts                  # Grafo de dependencias de código (imports 1-hop)
│   ├── usageTracker.ts               # Tokens, latencia, disponibilidad %, coste USD y benchmarks por rol
│   ├── orchestrator.ts               # Supervisor multi-agente paralelo y síntesis central
│   ├── agent.ts                      # Coding Agent y AgentTools con auditoría estructurada
│   ├── workspace.ts                  # WorkspaceManager con aislamiento, symlinks y backups SHA-256
│   ├── media.ts & repos.ts           # Generación multimedia e importación segura de repositorios
│   └── validation.ts                 # Esquemas Zod para validación estricta HTTP
├── src/
│   ├── App.tsx                       # Shell principal, Google Auth, React.lazy + Suspense
│   ├── components/
│   │   ├── DashboardTab.tsx          # Panel principal, acceso comunitario/BYOK y observabilidad
│   │   ├── EngineeringTab.tsx        # Workflows, skills, learning, gates, worktrees y extensiones
│   │   ├── LiveStudioTab.tsx         # Editor + vista previa aislada (+ live-studio/codeUtils.tsx)
│   │   ├── GlobalChatTab.tsx         # Orquestación multiagente (+ global-chat/AgentExecutionCard.tsx)
│   │   ├── ProvidersTab.tsx          # Gestión de proveedores (+ providers/BackupKeysSection.tsx)
│   │   ├── UsageResourcesPanel.tsx   # Gráficos SVG de disponibilidad, latencia, tokens y roles
│   │   ├── MemoryManagerModal.tsx    # Gestor de memoria 3 niveles + búsqueda semántica BM25
│   │   └── ModelsTab.tsx             # Catálogo unificado con favoritos (★) y filtros por tier
│   └── services/firestoreStore.ts    # Persistencia Firestore aislada por UID con reglas estrictas
├── tests/                            # Suites Vitest (seguridad, Firestore, resiliencia, evolución universal)
├── CONTRIBUTING.md                   # Guía para colaboradores, presets y manifiestos de extensión
├── firestore.rules                   # Reglas Firestore validadas por UID, email verificado y schema
├── firebase-blueprint.json           # Esquema declarativo Firestore
└── security_spec.md                  # Especificación de seguridad, fronteras de confianza y Dirty Dozen
```

## Variables de entorno relevantes (`.env.example`)

- `MINATO_ALLOW_EXTERNAL=false`: mantiene el servidor escuchando únicamente en `127.0.0.1` salvo activación explícita.
- `MINATO_ADMIN_SECRET`: secreto administrativo requerido para rutas sensibles cuando se habilita acceso externo o protección administrativa adicional.
- `MINATO_VAULT_SECRET`: clave maestra opcional para cifrado AES-256-GCM de credenciales locales.
- `MINATO_PREVIEW_ORIGIN`: origen dedicado opcional para aislar las vistas previas de Live Studio.
- `MINATO_COMMUNITY_DAILY_LIMIT` / `MINATO_COMMUNITY_RPM`: límites diarios y por minuto aplicables a recursos comunitarios compartidos (no afectan claves BYOK propias ni modelos locales).
- `MINATO_DATA_DIR`: ruta personalizada para almacenamiento local persistente (por defecto `~/.minato`).

## Requisitos y ejecución

```bash
npm install
cp .env.example .env   # opcional
npm run dev            # Inicia Express + Vite en http://127.0.0.1:3000
```

## Verificación, linting y pruebas

```bash
npm test               # Suite completa (seguridad, reglas Firestore, resiliencia y evolución universal)
npm run typecheck      # Verificación TypeScript estricta (tsc --noEmit)
npm run lint:eslint    # ESLint + plugin eslint-plugin-security-rules para firestore.rules
npm run build          # Compilación de producción con chunks lazy (Vite)
```

