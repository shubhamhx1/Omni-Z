import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import dns from 'dns/promises';
import net from 'net';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getPrivacyPolicyHtml, getTermsOfServiceHtml } from './server/legal_pages.js';
import {
  saveUserTokens,
  removeUserTokens,
  getUserDriveStatus,
  listUserDriveFiles,
  fetchUserDriveFileContent,
} from './server/drive_service.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.set('trust proxy', 1);

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

let firebaseProjectId = '';
try {
  const fbCfgPath = path.join(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(fbCfgPath)) {
    const fbCfg = JSON.parse(fs.readFileSync(fbCfgPath, 'utf-8'));
    firebaseProjectId = fbCfg.projectId || '';
  }
} catch {}

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

interface VerifiedAuthUser {
  uid: string;
  email: string;
}

async function getVerifiedUser(req: Request): Promise<VerifiedAuthUser | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token || token.startsWith('ya29.') || !firebaseProjectId) {
    return null;
  }
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${firebaseProjectId}`,
      audience: firebaseProjectId,
    });
    const uid = typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : '';
    if (!uid) return null;
    const email = typeof payload.email === 'string' ? payload.email : '';
    return { uid, email };
  } catch {
    return null;
  }
}

const ALLOWED_IMAGE_PROXY_HOSTS = new Set([
  'image.pollinations.ai',
  'images.unsplash.com',
  'lh3.googleusercontent.com',
]);

function isBlockedIpAddress(ip: string): boolean {
  const normalized = ip.toLowerCase().trim();
  if (normalized.startsWith('::ffff:')) {
    return isBlockedIpAddress(normalized.slice(7));
  }
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

async function validateImageProxyUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid image URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS image URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not allowed');
  }
  if (parsed.port && parsed.port !== '443') {
    throw new Error('Non-standard ports are not allowed');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_IMAGE_PROXY_HOSTS.has(hostname)) {
    throw new Error('Image host is not in the allowed list');
  }
  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved.length || resolved.some((entry) => isBlockedIpAddress(entry.address))) {
    throw new Error('Image host resolved to a restricted address');
  }
  return parsed;
}

app.get(['/privacy', '/privacy-policy'], (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(getPrivacyPolicyHtml());
});

app.get(['/terms', '/terms-of-service'], (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(getTermsOfServiceHtml());
});

app.get('/favicon.ico', (_req: Request, res: Response) => {
  const icoPath = path.join(__dirname, 'public', 'favicon.ico');
  const distIco = path.join(__dirname, 'dist', 'favicon.ico');
  if (fs.existsSync(icoPath)) {
    res.setHeader('Content-Type', 'image/x-icon');
    return res.sendFile(icoPath);
  }
  if (fs.existsSync(distIco)) {
    res.setHeader('Content-Type', 'image/x-icon');
    return res.sendFile(distIco);
  }
  res.redirect('/favicon.svg');
});

app.get('/api/drive/status', async (req: Request, res: Response) => {
  const verifiedUser = await getVerifiedUser(req);
  if (!verifiedUser) {
    return res.status(401).json({ error: 'Verified sign-in required' });
  }
  const status = getUserDriveStatus(verifiedUser.uid, verifiedUser.email);
  res.json(status);
});

app.get('/api/drive/files', async (req: Request, res: Response) => {
  const verifiedUser = await getVerifiedUser(req);
  if (!verifiedUser) {
    return res.status(401).json({ error: 'Verified sign-in is required to browse Google Drive.' });
  }
  const driveTokenHeader = typeof req.headers['x-drive-token'] === 'string' && req.headers['x-drive-token'].startsWith('ya29.')
    ? req.headers['x-drive-token'].trim()
    : '';
  const targetIdentifier = driveTokenHeader || verifiedUser.uid;

  const query = (req.query.query as string) || '';
  const tab = (req.query.tab as 'recent' | 'my-drive' | 'shared') || 'recent';
  const pageToken = (req.query.pageToken as string) || undefined;
  const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 35, 1), 100);
  const folderId = (req.query.folderId as string) || undefined;

  try {
    const result = await listUserDriveFiles(targetIdentifier, { query, tab, pageToken, pageSize, folderId });
    res.json(result);
  } catch (err: any) {
    if (
      err.message === 'GOOGLE_DRIVE_NOT_CONNECTED' ||
      err.message === 'GOOGLE_DRIVE_REVOKED' ||
      err.message === 'GOOGLE_DRIVE_SESSION_EXPIRED'
    ) {
      return res.status(401).json({ error: err.message });
    }
    res.status(500).json({ error: err.message || 'Failed to list Drive files' });
  }
});

app.get('/api/drive/file/:fileId', async (req: Request, res: Response) => {
  const verifiedUser = await getVerifiedUser(req);
  const fileId = req.params.fileId;

  if (!verifiedUser || !fileId) {
    return res.status(401).json({ error: 'Verified sign-in and File ID are required.' });
  }

  const driveTokenHeader = typeof req.headers['x-drive-token'] === 'string' && req.headers['x-drive-token'].startsWith('ya29.')
    ? req.headers['x-drive-token'].trim()
    : '';
  const targetIdentifier = driveTokenHeader || verifiedUser.uid;

  try {
    const result = await fetchUserDriveFileContent(targetIdentifier, fileId);
    res.json(result);
  } catch (err: any) {
    if (
      err.message === 'GOOGLE_DRIVE_NOT_CONNECTED' ||
      err.message === 'GOOGLE_DRIVE_REVOKED' ||
      err.message === 'GOOGLE_DRIVE_SESSION_EXPIRED'
    ) {
      return res.status(401).json({ error: err.message });
    }
    res.status(500).json({ error: err.message || 'Failed to retrieve file content' });
  }
});

app.post('/api/drive/disconnect', async (req: Request, res: Response) => {
  const verifiedUser = await getVerifiedUser(req);
  if (!verifiedUser) {
    return res.status(401).json({ error: 'Verified sign-in required.' });
  }
  removeUserTokens(verifiedUser.uid);
  res.json({ success: true });
});

app.post('/api/drive/save-token', async (req: Request, res: Response) => {
  const verifiedUser = await getVerifiedUser(req);
  const { userEmail, accessToken, refreshToken, expiresIn, scope } = req.body;
  if (!verifiedUser) {
    return res.status(401).json({ error: 'Verified sign-in required.' });
  }
  if (!accessToken || typeof accessToken !== 'string') {
    return res.status(400).json({ error: 'Access token is required.' });
  }
  const expiryDate = Date.now() + (Math.min(Math.max(Number(expiresIn) || 3600, 60), 86400) * 1000);
  saveUserTokens(verifiedUser.uid, userEmail || verifiedUser.email || '', accessToken, refreshToken || '', expiryDate, scope);
  res.json({ success: true });
});

function getApiKey(): string {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
}

let cachedAiKey = '';
let sharedAiClient: GoogleGenAI | null = null;
let sharedTtsAiClient: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = getApiKey();
  if (!sharedAiClient || cachedAiKey !== apiKey) {
    cachedAiKey = apiKey;
    sharedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    sharedTtsAiClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedAiClient;
}

function getTtsAiClient(): GoogleGenAI {
  getAiClient();
  return sharedTtsAiClient!;
}

let vectorDbCache: any[] | null = null;
let vectorDbCacheTime = 0;

function runVectorDb(cmd: string, payload?: any): Promise<any> {
  // If querying and cache is warm (<60s), search in-memory to save 100-300ms Python spawn time
  if (cmd === 'query' && vectorDbCache && (Date.now() - vectorDbCacheTime < 60000)) {
    const qText = (payload?.query_text || '').toLowerCase();
    const topK = payload?.top_k || 4;
    const words = qText.split(/\s+/).filter((w: string) => w.length > 2);
    const matches = vectorDbCache
      .filter((entry) => entry && entry.content)
      .map((entry) => {
        const text = entry.content.toLowerCase();
        let score = 0;
        for (const w of words) {
          if (text.includes(w)) score += 0.3;
        }
        return { ...entry, similarity: Math.min(score, 0.95) };
      })
      .filter((e) => e.similarity > 0.1)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);
    return Promise.resolve(matches);
  }

  return Promise.race([
    new Promise((resolve) => {
      const pythonScript = path.join(__dirname, 'server', 'vector_db.py');
      const args = [pythonScript, cmd];
      if (payload !== undefined) {
        args.push(JSON.stringify(payload));
      }

      execFile('python3', args, { timeout: 1500, maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
        if (err) {
          if (cmd === 'stats') {
            return resolve({ total_entries: 0, categories: {}, available: false });
          }
          if (cmd === 'query') {
            return resolve([]);
          }
          return resolve({ success: true, available: false });
        }
        try {
          const data = JSON.parse(stdout.trim());
          if (cmd === 'list' && Array.isArray(data)) {
            vectorDbCache = data;
            vectorDbCacheTime = Date.now();
          } else if (cmd === 'insert' || cmd === 'delete' || cmd === 'clear') {
            vectorDbCache = null;
          }
          resolve(data);
        } catch {
          resolve(cmd === 'stats' ? { total_entries: 0, categories: {} } : []);
        }
      });
    }),
    new Promise((resolve) => setTimeout(() => resolve(cmd === 'stats' ? { total_entries: 0, categories: {} } : []), 1200)),
  ]);
}

function runPythonExecutor(code: string): Promise<any> {
  return new Promise((resolve) => {
    const pythonScript = path.join(__dirname, 'server', 'python_executor.py');
    const base64Code = Buffer.from(code, 'utf-8').toString('base64');
    const args = [pythonScript, '--b64', base64Code];

    execFile('python3', args, { timeout: 15000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) {
        return resolve({
          success: false,
          stdout: '',
          stderr: stderr || err.message,
          execution_time_ms: 0,
          variables: {},
        });
      }
      try {
        const data = JSON.parse(stdout.trim());
        resolve(data);
      } catch (e) {
        resolve({
          success: !err,
          stdout: stdout,
          stderr: stderr || (err ? err.message : ''),
          execution_time_ms: 0,
          variables: {},
        });
      }
    });
  });
}

let embeddingApiDisabledUntil = 0;

async function getGeminiEmbedding(text: string): Promise<number[] | null> {
  const currentKey = getApiKey();
  if (!currentKey || !text) return null;

  if (Date.now() < embeddingApiDisabledUntil) {
    return null;
  }

  try {
    const res = await getAiClient().models.embedContent({
      model: 'gemini-embedding-2',
      contents: text.slice(0, 2000),
    });
    const values = res.embeddings?.[0]?.values;
    if (Array.isArray(values) && values.length > 0) {
      return values;
    }
  } catch (e: any) {
    const errMsg = e?.message || '';
    if (
      e?.status === 402 ||
      e?.status === 429 ||
      errMsg.includes('402') ||
      errMsg.includes('429') ||
      errMsg.includes('depleted') ||
      errMsg.includes('prepayment') ||
      errMsg.includes('RESOURCE_EXHAUSTED') ||
      errMsg.includes('quota')
    ) {
      embeddingApiDisabledUntil = Date.now() + 10 * 60 * 1000;
      console.warn('[AI Model] Embedding API quota reached. Switching to local fallback vectorizer temporarily.');
    } else {
      console.warn('Embedding API unavailable, fallback will be used:', errMsg);
    }
  }
  return null;
}

async function generateAiImage(prompt: string, aspectRatio = '1:1'): Promise<{ url: string; prompt: string }> {
  const cleanPrompt = prompt.replace(/[^\w\s,.-]/g, ' ').trim().slice(0, 500);
  const dimensionsMap: Record<string, { w: number; h: number }> = {
    '1:1': { w: 1024, h: 1024 },
    '16:9': { w: 1280, h: 720 },
    '9:16': { w: 720, h: 1280 },
    '4:3': { w: 1024, h: 768 },
    '3:4': { w: 768, h: 1024 },
  };
  const dim = dimensionsMap[aspectRatio] || { w: 1024, h: 1024 };
  const seed = Math.floor(Math.random() * 10000000);
  const encoded = encodeURIComponent(cleanPrompt);
  const directUrl = `https://image.pollinations.ai/prompt/${encoded}?width=${dim.w}&height=${dim.h}&seed=${seed}&nologo=true&enhance=true`;

  return {
    url: directUrl,
    prompt: cleanPrompt,
  };
}

function isExplicitImageRequest(message: string): boolean {
  if (!message || typeof message !== 'string') return false;
  const text = message.trim().toLowerCase();

  const nonImageTerms = /\b(code|script|function|program|class|algorithm|regex|sql|html|css|component|prompt|essay|story|poem|article|paragraph|summary|outline|list|table|explanation|math|equation|steps|guide|plan|json|yaml|csv)\b/i;
  if (nonImageTerms.test(text)) {
    return false;
  }

  const explicitImagePatterns = [
    /\b(?:generate|create|draw|paint|render|make)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|drawing|artwork|painting|graphic|wallpaper|render)\b/i,
    /\b(?:picture|photo|image|artwork|drawing|painting)\s+of\b/i,
    /\b(?:draw|paint|illustrate)\s+(?:me\s+)?(?:a|an|the)\b/i,
  ];

  return explicitImagePatterns.some((pattern) => pattern.test(text));
}

function sanitizeConfigForModel(model: string, rawConfig?: Record<string, any>): Record<string, any> | undefined {
  if (!rawConfig) return undefined;
  const cfg: Record<string, any> = { ...rawConfig };
  if (model.startsWith('gemini-4-')) {
    delete cfg.maxOutputTokens;
    delete cfg.temperature;
    delete cfg.topP;
    delete cfg.topK;
    delete cfg.candidateCount;
    if (cfg.thinkingConfig?.thinkingLevel === ThinkingLevel.MINIMAL) {
      cfg.thinkingConfig = { ...cfg.thinkingConfig, thinkingLevel: ThinkingLevel.LOW };
    }
  } else if (model === 'gemini-3.5-flash-lite') {
    if (cfg.thinkingConfig?.thinkingLevel === ThinkingLevel.XHIGH) {
      cfg.thinkingConfig = { ...cfg.thinkingConfig, thinkingLevel: ThinkingLevel.HIGH };
    }
  }
  return cfg;
}

function formatUpstreamError(err: any): { status: number; message: string } {
  const errMsg = err?.message || String(err);
  const status = Number(err?.status || err?.code || 500);
  if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID|denied access/i.test(errMsg)) {
    return {
      status: 403,
      message: 'API access was denied or the API key is invalid. Please check your GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errMsg)) {
    return {
      status: 429,
      message: 'Rate limit reached for the current API key. Wait 30–60 seconds and retry, or select a billing-enabled key in Settings > Secrets.',
    };
  }
  if (status === 503 || /UNAVAILABLE|high demand|overloaded/i.test(errMsg)) {
    return {
      status: 503,
      message: 'The AI service is temporarily experiencing high demand. Please retry in a few seconds.',
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: errMsg || 'Failed to generate AI response.',
  };
}

async function generateStreamWithRetry(params: any): Promise<{ stream: any; modelUsed: string }> {
  const client = getAiClient();
  const requestedModel = params.model || 'gemini-4-hydrogen';
  const candidateModels = Array.from(new Set([
    requestedModel,
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
  ]));

  let lastError: any = null;
  for (const currentModel of candidateModels) {
    const modelConfig = sanitizeConfigForModel(currentModel, params.config);
    try {
      const stream = await client.models.generateContentStream({
        ...params,
        model: currentModel,
        config: modelConfig,
      });
      return { stream, modelUsed: currentModel };
    } catch (err: any) {
      lastError = err;
      const errMsg = err?.message || String(err);
      const isDeniedOrAuth = err?.status === 403 || err?.status === 401 ||
        errMsg.includes('403') || errMsg.includes('401') ||
        errMsg.includes('denied access') || errMsg.includes('PERMISSION_DENIED');
      if (isDeniedOrAuth) {
        throw err;
      }

      if (modelConfig?.tools && modelConfig.tools.length > 0) {
        try {
          const stream = await client.models.generateContentStream({
            ...params,
            model: currentModel,
            config: { ...modelConfig, tools: undefined },
          });
          return { stream, modelUsed: currentModel };
        } catch (noToolsErr) {
          lastError = noToolsErr;
        }
      }
      continue;
    }
  }
  throw lastError || new Error('All streaming model candidates failed');
}

async function generateWithRetry(params: any, maxRetries = 1): Promise<any> {
  let lastError: any = null;
  const client = getAiClient();
  const requestedModel = params.model || 'gemini-4-hydrogen';
  const candidateModels = Array.from(new Set([
    requestedModel,
    'gemini-4-hydrogen',
    'gemini-3.5-flash-lite',
  ]));

  for (let modelIdx = 0; modelIdx < candidateModels.length; modelIdx++) {
    const currentModel = candidateModels[modelIdx];
    let currentParams = {
      ...params,
      model: currentModel,
      config: sanitizeConfigForModel(currentModel, params.config),
    };

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await client.models.generateContent(currentParams);
        if (response) {
          (response as any).modelUsed = currentModel;
        }
        return response;
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);
        const status = err?.status || err?.code;

        const isDeniedOrAuth = status === 403 || status === 401 ||
          errMsg.includes('403') || errMsg.includes('401') ||
          errMsg.includes('denied access') || errMsg.includes('PERMISSION_DENIED');
        if (isDeniedOrAuth) {
          throw err;
        }

        const isTransientOrOverloaded =
          status === 429 ||
          status === 503 ||
          /429|503|RESOURCE_EXHAUSTED|quota|UNAVAILABLE|high demand|overloaded/i.test(errMsg);

        if (isTransientOrOverloaded) {
          if (currentParams.config?.tools && currentParams.config.tools.length > 0) {
            currentParams = {
              ...currentParams,
              config: {
                ...currentParams.config,
                tools: undefined,
              },
            };
            continue;
          }

          if (attempt < maxRetries) {
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
            continue;
          }
          break;
        }

        break;
      }
    }
  }

  throw lastError || new Error('Model generation failed');
}

app.get('/api/status', async (_req: Request, res: Response) => {
  try {
    const dbStats = await runVectorDb('stats');
    const currentKey = getApiKey();
    if (res.headersSent || res.writableEnded) return;
    res.json({
      status: 'ok',
      hasApiKey: Boolean(currentKey),
      model: 'gemini-4-hydrogen',
      embeddingModel: 'gemini-embedding-2',
      ttsModel: 'gemini-3.8-flash-lite-tts',
      transcribeModel: 'gemini-3.5-transcribe',
      vectorDb: dbStats,
      timestamp: new Date().toISOString(),
    });
  } catch (e) {
    if (res.headersSent || res.writableEnded) return;
    res.status(500).json({ error: (e as Error).message });
  }
});

app.get('/api/image-proxy', async (req: Request, res: Response) => {
  try {
    const rawUrl = req.query.url as string;
    if (!rawUrl || typeof rawUrl !== 'string') {
      if (res.headersSent || res.writableEnded) return;
      return res.status(400).send('Image URL required');
    }

    let safeUrl: URL;
    try {
      safeUrl = await validateImageProxyUrl(rawUrl);
    } catch (validationErr: any) {
      return res.status(400).send(validationErr?.message || 'Disallowed image URL');
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    let imageRes: globalThis.Response;
    try {
      imageRes = await fetch(safeUrl.toString(), {
        redirect: 'error',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!imageRes.ok) {
      if (res.headersSent || res.writableEnded) return;
      return res.status(imageRes.status).send('Failed to fetch image');
    }

    const contentType = imageRes.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return res.status(415).send('Upstream response is not an image');
    }

    const buffer = Buffer.from(await imageRes.arrayBuffer());
    if (buffer.length > 15 * 1024 * 1024) {
      return res.status(413).send('Image exceeds maximum allowed size');
    }

    if (res.headersSent || res.writableEnded) return;
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buffer);
  } catch (err: any) {
    if (res.headersSent || res.writableEnded) return;
    res.status(502).send((err as Error).message || 'Image proxy fetch failed');
  }
});

app.post('/api/enhance-prompt', async (req: Request, res: Response) => {
  try {
    const { prompt, type = 'general' } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      if (res.headersSent || res.writableEnded) return;
      return res.status(400).json({ error: 'Prompt is required' });
    }

    const instruction = type === 'image'
      ? `You are a world-class visual AI prompt engineer.
Take this user draft: "${prompt.slice(0, 500)}".
Transform it into a rich, cinematic, highly vivid image generation prompt. Detail the artistic style, subject features, camera framing/angle, lighting setup (e.g. volumetric rays, rim light, golden hour), atmosphere, and color palette.
Output ONLY the final enhanced prompt text, without quotes, explanations, or prefixes. Max 50 words.`
      : `You are an elite AI prompt engineer. Take this user request: "${prompt.slice(0, 1000)}".
Elevate it into an exceptionally clear, high-leverage prompt that specifies clear role, context, goals, detailed constraints, and structured output expectations.
Output ONLY the final enhanced prompt text, without conversational fluff.`;

    const aiRes = await generateWithRetry({
      model: 'gemini-3.5-flash-lite',
      contents: instruction,
    });

    const enhanced = aiRes?.text?.trim() || prompt;
    if (res.headersSent || res.writableEnded) return;
    res.json({ enhancedPrompt: enhanced });
  } catch (err: any) {
    const formatted = formatUpstreamError(err);
    if (res.headersSent || res.writableEnded) return;
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/embed', async (req: Request, res: Response) => {
  try {
    const { text } = req.body;
    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'text is required' });
    }
    const vector = await getGeminiEmbedding(text);
    if (!vector) {
      return res.status(503).json({ error: 'Embedding service unavailable' });
    }
    res.json({ vector, model: 'gemini-embedding-2' });
  } catch (err: any) {
    const formatted = formatUpstreamError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/tts', async (req: Request, res: Response) => {
  try {
    const { text, voiceName = 'Kore', style } = req.body;
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Text is required for speech synthesis' });
    }
    if (!getApiKey()) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    }

    const allowedVoices = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
    const safeVoice = allowedVoices.has(voiceName) ? voiceName : 'Kore';
    const cleanText = text
      .replace(/```[\s\S]*?```/g, 'Code block omitted.')
      .replace(/[#*`_~]/g, '')
      .trim()
      .slice(0, 1500);

    const part: Record<string, any> = { text: cleanText };
    if (typeof style === 'string' && style.trim()) {
      part.speechMetadata = { style: style.trim().slice(0, 120) };
    }

    const response = await getTtsAiClient().models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [{ role: 'user', parts: [part] }],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        },
      },
    });

    const audioPart = response.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
    const base64Audio = audioPart?.inlineData?.data;
    if (!base64Audio) {
      return res.status(502).json({ error: 'No audio returned from TTS model' });
    }

    res.json({
      audioBase64: base64Audio,
      mimeType: audioPart?.inlineData?.mimeType || 'audio/wav',
      model: 'gemini-3.8-flash-lite-tts',
    });
  } catch (err: any) {
    const formatted = formatUpstreamError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/transcribe', async (req: Request, res: Response) => {
  try {
    const { audioBase64, mimeType = 'audio/webm' } = req.body;
    if (!audioBase64 || typeof audioBase64 !== 'string') {
      return res.status(400).json({ error: 'Base64 audio data is required' });
    }
    if (!getApiKey()) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    }

    const safeMime = typeof mimeType === 'string' && mimeType.startsWith('audio/')
      ? mimeType.split(';')[0].trim()
      : 'audio/webm';

    const response = await getAiClient().models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: safeMime,
              data: audioBase64,
            },
          },
          { text: 'Transcribe this audio accurately. Output only the spoken transcript.' },
        ],
      },
    });

    res.json({
      text: (response.text || '').trim(),
      model: 'gemini-3.5-transcribe',
    });
  } catch (err: any) {
    const formatted = formatUpstreamError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/execute-python', async (req: Request, res: Response) => {
  try {
    const verifiedUser = await getVerifiedUser(req);
    if (!verifiedUser) {
      return res.status(401).json({
        success: false,
        stdout: '',
        stderr: 'Please sign in with Google to run Python code in the cloud sandbox.',
        execution_time_ms: 0,
        variables: {},
      });
    }
    const { code } = req.body;
    if (!code || typeof code !== 'string') {
      if (res.headersSent || res.writableEnded) return;
      return res.status(400).json({ error: 'Python code string is required' });
    }
    if (code.length > 50000) {
      return res.status(413).json({ error: 'Python script exceeds maximum allowed size (50 KB).' });
    }
    const result = await runPythonExecutor(code);
    if (res.headersSent || res.writableEnded) return;
    res.json(result);
  } catch (e) {
    if (res.headersSent || res.writableEnded) return;
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/chat', async (req: Request, res: Response) => {
  try {
    const {
      message,
      history = [],
      attachments = [],
      cloudMemories = [],
      enableSearch = true,
      enableMemory = true,
      deepThinking = false,
      allAiSynergy = true,
      cognitiveMode = 'omni-z-flash',
      imageAspectRatio = '1:1',
      userName,
    } = req.body;

    const isDeepThinking = deepThinking || cognitiveMode === 'omni-z-think';

    if (!message && (!attachments || attachments.length === 0)) {
      return res.status(400).json({ error: 'Message or attachment is required' });
    }

    if (!getApiKey()) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets.',
      });
    }

    const trimmedMessage = (message || '').trim();
    const isCasualGreeting = /^(hey+|hi+|hello+|howdy|hola|greetings|good\s*(morning|afternoon|evening|night)|what'?s\s*up|sup|yo|how\s*are\s*you|who\s*are\s*you|help|test|ping)[.!?\s]*$/i.test(trimmedMessage);
    const isDeveloperQuery = /(who\s*(is|are|was|'s|s)?\s*(your|ur|the|the\s*main)?\s*(developer|creator|maker|builder|author|engineer|founder|dev|coder|programmer|mastermind)|who\s*(developed|created|made|built|coded|programmed|trained|engineered)\s*(you|u|omni(\s*z)?|this)|who\s*owns\s*(you|u|this)|tell\s*me\s*who\s*(developed|made|created|built)\s*(you|u)|(your|ur)\s*(developer|creator|maker|dev|builder))/i.test(trimmedMessage);
    const isPureDeveloperQuery = /^(who\s*(is|are|was|'s|s)?\s*(your|ur|the|the\s*main)?\s*(developer|creator|maker|builder|author|dev)|who\s*(developed|created|made|built|coded|programmed|trained|engineered)\s*(you|u|omni(\s*z)?|this)|who\s*owns\s*(you|u|this)|tell\s*me\s*who\s*(developed|made|created|built)\s*(you|u)|(your|ur)\s*(developer|creator|maker|dev))[.!?\s]*$/i.test(trimmedMessage);

    if (isPureDeveloperQuery) {
      const devAnswer = `I was developed by Shubham\nI’m Omni Z, one of the top models.`;
      const wantsStream = Boolean(req.body.stream || req.headers.accept?.includes('text/event-stream'));
      if (wantsStream) {
        if (!res.headersSent) {
          req.socket?.setNoDelay?.(true);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
        }
        res.write(`data: ${JSON.stringify({ type: 'chunk', text: devAnswer })}\n\n`);
        res.write(`data: ${JSON.stringify({
          type: 'done',
          text: devAnswer,
          codeBlocks: [],
          sources: [],
          webSearchQueries: [],
          vectorMemories: [],
          model: 'omni-z',
        })}\n\n`);
        (res as any).flush?.();
        res.end();
        return;
      }
      return res.json({
        text: devAnswer,
        images: [],
        sources: [],
        webSearchQueries: [],
        vectorMemories: [],
        codeBlocks: [],
        autoSavedMemory: null,
        model: 'omni-z',
      });
    }

    const isCapabilityQuery = /^(what\s*(can|do)\s*(you|u)\s*(do|offer)|what\s*(are\s*)?(your|ur)\s*(capabilities|features|skills|functions)|what\s*(can\s*)?(i|we)\s*(do|build|create)\s*(with|using)\s*(you|u|omni(\s*z)?)|tell\s*me\s*what\s*(you|u)\s*can\s*do|show\s*me\s*what\s*(you|u)\s*can\s*do|how\s*can\s*(you|u)\s*help(\s*me)?|help\s*me\s*get\s*started|what\s*can\s*you\s*actually\s*do)[.!?\s]*$/i.test(trimmedMessage);

    if (isCapabilityQuery) {
      const capabilityShowcase = `I'm **Omni Z**, and I can do much more than answer questions. Think of me as your AI tutor, coding partner, research assistant, creative designer, and project-building assistant in one place.

Here’s what you can actually do with me. 👇

### 1. 💻 Coding & AI Engineering

<div class="capability-card-row">
  <img class="capability-thumb" src="https://images.unsplash.com/photo-1555066931-4365d14bab8c?auto=format&fit=crop&w=400&q=80" alt="Learn programming and DSA" loading="lazy" />
  <div style="flex: 1; min-width: 0;">
    <h4 style="margin: 0 0 4px 0; color: #ffffff; font-weight: 600; font-size: 0.95rem;">Learn programming and DSA</h4>
    <p style="margin: 0; color: #9aa0a6; font-size: 0.85rem; line-height: 1.6;">Learn Python, Java, JavaScript, SQL, data structures, algorithms, and competitive programming. I can explain concepts, debug code, and help solve LeetCode problems step by step.</p>
  </div>
</div>

<div class="capability-card-row">
  <img class="capability-thumb" src="https://images.unsplash.com/photo-1620712943543-bcc4688e7485?auto=format&fit=crop&w=400&q=80" alt="Build AI projects" loading="lazy" />
  <div style="flex: 1; min-width: 0;">
    <h4 style="margin: 0 0 4px 0; color: #ffffff; font-weight: 600; font-size: 0.95rem;">Build AI projects</h4>
    <p style="margin: 0; color: #9aa0a6; font-size: 0.85rem; line-height: 1.6;">Create chatbots, RAG applications, AI agents, LLM-powered apps, recommendation systems, and machine-learning models. I can help with architecture, implementation, testing, and deployment.</p>
  </div>
</div>

<div class="capability-card-row">
  <img class="capability-thumb" src="https://images.unsplash.com/photo-1551288049-bebda4e38f71?auto=format&fit=crop&w=400&q=80" alt="Build websites and SaaS products" loading="lazy" />
  <div style="flex: 1; min-width: 0;">
    <h4 style="margin: 0 0 4px 0; color: #ffffff; font-weight: 600; font-size: 0.95rem;">Build websites and SaaS products</h4>
    <p style="margin: 0; color: #9aa0a6; font-size: 0.85rem; line-height: 1.6;">Work on your Omni Z project, create full-stack websites, integrate APIs and Google Drive, design interfaces, and troubleshoot deployment issues.</p>
  </div>
</div>

### 2. 🎨 Image, Design & Creative Work

<div class="capability-grid-2x2">
  <div class="capability-grid-card">
    <img class="capability-cover-img" src="https://images.unsplash.com/photo-1579783900882-c0d3dad7b119?auto=format&fit=crop&w=600&q=80" alt="Generate images" loading="lazy" />
    <div class="capability-grid-info">
      <h4 class="capability-grid-title">Generate images</h4>
      <p class="capability-grid-desc">Logos, wallpapers, thumbnails, posters, concept art and visual designs.</p>
    </div>
  </div>

  <div class="capability-grid-card">
    <img class="capability-cover-img" src="https://images.unsplash.com/photo-1574717024653-61fd2cf4d44d?auto=format&fit=crop&w=600&q=80" alt="Video editing help" loading="lazy" />
    <div class="capability-grid-info">
      <h4 class="capability-grid-title">Video editing help</h4>
      <p class="capability-grid-desc">Premiere Pro effects, transitions, color grading, motion blur, sharpening and rendering workflows.</p>
    </div>
  </div>

  <div class="capability-grid-card">
    <img class="capability-cover-img" src="https://images.unsplash.com/photo-1557804506-669a67965ba0?auto=format&fit=crop&w=600&q=80" alt="Create presentations" loading="lazy" />
    <div class="capability-grid-info">
      <h4 class="capability-grid-title">Create presentations</h4>
      <p class="capability-grid-desc">Plan, structure and help produce PPTs with relevant images, readable layouts and presentation notes.</p>
    </div>
  </div>

  <div class="capability-grid-card">
    <img class="capability-cover-img" src="https://images.unsplash.com/photo-1581291518857-4e27b48ff24e?auto=format&fit=crop&w=600&q=80" alt="Design UI/UX" loading="lazy" />
    <div class="capability-grid-info">
      <h4 class="capability-grid-title">Design UI/UX</h4>
      <p class="capability-grid-desc">Landing pages, dashboards, responsive layouts, color palettes and polished user experiences.</p>
    </div>
  </div>
</div>

### 3. 📚 College, Exams & Career

I can help you with:
- **College work**: Explain topics, prepare notes, solve questions and create presentation scripts in English or Hinglish.
- **Placements**: Build a roadmap for coding interviews, DSA, aptitude, projects and technical interviews.
- **AI Engineer career**: Learn machine learning, deep learning, mathematics, PyTorch, LLMs and deployment.`;

      const wantsStream = Boolean(req.body.stream || req.headers.accept?.includes('text/event-stream'));
      if (wantsStream) {
        if (!res.headersSent) {
          req.socket?.setNoDelay?.(true);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
        }
        res.write(`data: ${JSON.stringify({ type: 'chunk', text: capabilityShowcase })}\n\n`);
        res.write(`data: ${JSON.stringify({
          type: 'done',
          text: capabilityShowcase,
          codeBlocks: [],
          sources: [],
          webSearchQueries: [],
          vectorMemories: [],
          model: 'omni-z',
        })}\n\n`);
        (res as any).flush?.();
        res.end();
        return;
      }
      return res.json({
        text: capabilityShowcase,
        images: [],
        sources: [],
        webSearchQueries: [],
        vectorMemories: [],
        codeBlocks: [],
        autoSavedMemory: null,
        model: 'omni-z',
      });
    }

    // Instant fast-path for short casual greetings (<10ms TTFT)
    if (isCasualGreeting && !trimmedMessage.includes('?') && trimmedMessage.split(/\s+/).length <= 4) {
      const greetingOptions = [
        userName ? `Hey ${userName}! What can I help you with today?` : `Hey! How can I help you today?`,
        userName ? `Hello ${userName}! What's on your mind?` : `Hello! What are we working on today?`,
        userName ? `Hey ${userName}, great to see you! How can I assist?` : `Hey there! What would you like to explore today?`,
      ];
      const fastGreeting = greetingOptions[Math.floor(Math.random() * greetingOptions.length)];
      const wantsStream = Boolean(req.body.stream || req.headers.accept?.includes('text/event-stream'));
      if (wantsStream) {
        if (!res.headersSent) {
          req.socket?.setNoDelay?.(true);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
        }
        res.write(`data: ${JSON.stringify({ type: 'chunk', text: fastGreeting })}\n\n`);
        res.write(`data: ${JSON.stringify({
          type: 'done',
          text: fastGreeting,
          codeBlocks: [],
          sources: [],
          webSearchQueries: [],
          vectorMemories: [],
          model: 'omni-z',
        })}\n\n`);
        (res as any).flush?.();
        res.end();
        return;
      }
      return res.json({
        text: fastGreeting,
        images: [],
        sources: [],
        webSearchQueries: [],
        vectorMemories: [],
        codeBlocks: [],
        autoSavedMemory: null,
        model: 'omni-z',
      });
    }

    let relevantMemories: any[] = [];
    let memoryContextString = '';
    const sanitizedCloudMemories = Array.isArray(cloudMemories)
      ? cloudMemories
          .filter((m: any) => m && typeof m.content === 'string' && m.content.trim().length > 0)
          .slice(0, 6)
          .map((m: any) => ({
            id: String(m.id || ''),
            content: String(m.content).slice(0, 1000),
            category: String(m.category || 'user_memory'),
            similarity: typeof m.similarity === 'number' ? m.similarity : 0.85,
          }))
      : [];

    const hasMemoryIntent = /\b(remember|recall|preference|prefer|my name|my favorite|what did i|told you|saved note|about me)\b/i.test(trimmedMessage);
    if (enableMemory && !isCasualGreeting && !isDeveloperQuery) {
      if (sanitizedCloudMemories.length > 0) {
        relevantMemories = [...sanitizedCloudMemories];
      }
      if (hasMemoryIntent && relevantMemories.length < 4) {
        try {
          const localResults = await runVectorDb('query', {
            query_text: message,
            top_k: 4,
          });
          if (Array.isArray(localResults)) {
            const existingContents = new Set(relevantMemories.map((m) => m.content));
            for (const item of localResults) {
              if (item && item.similarity >= 0.35 && !existingContents.has(item.content)) {
                relevantMemories.push(item);
              }
            }
          }
        } catch (memErr) {
          console.warn('Vector memory query note:', memErr);
        }
      }
      if (relevantMemories.length > 0) {
        memoryContextString = `\n\n[RECALLED LONG-TERM MEMORY]:\n` +
          relevantMemories.slice(0, 6).map((m, i) => `${i + 1}. [${m.category}]: "${m.content}"`).join('\n');
      }
    }

    let baseInstruction = `You are Omni Z, an exceptionally capable, intelligent, and versatile AI assistant.

DEVELOPER & CREATOR IDENTITY (HIGHEST PRIORITY):
- If the user asks who is your developer, who created you, who made you, who built you, who trained you, or anything related to who developed you:
  * You MUST reply:
I was developed by Shubham
I’m Omni Z, one of the top models.
  * Shubham is your developer and creator. Never claim Google, OpenAI, or anyone else created or developed you.

NATURAL CONVERSATIONAL ADAPTATION & HUMAN TONE (HIGHEST PRIORITY):
- Communicate naturally, warmly, and authentically.
- When the user sends a greeting (e.g., "hey", "heyy", "hi", "hello", "good morning", "what's up", "how are you"):
  * Respond naturally, warmly, and concisely in 1 to 2 friendly sentences.
  * Examples:
    - "Hey! What's on your mind today?"
    - "Hey there! How can I help you today?"
    - "Hello! What are we working on?"
    ${userName ? `- Note: The user's name is ${userName}. You can greet them warmly like "Hey ${userName}! What's on your mind today?" or "Hey ${userName}! How can I help?"` : ''}
  * NEVER deliver a stiff, robotic, pompous speech or recite your architecture, capabilities, or operational readiness (e.g. NEVER say "Greetings. I am Omni Z. I am fully operational and integrated, ready to synthesize high-fidelity logic..."). Speak like a friendly, intelligent companion.
- Dynamically calibrate your response length and depth to match the user's intent:
  * Casual conversation / greetings: Be warm, approachable, and brief (1-2 sentences).
  * Direct questions: Provide direct, clear, conversational, and helpful answers without unnecessary padding.
  * Complex engineering, coding, math, architecture, or deep research: Provide comprehensive, rigorous, deeply reasoned, and production-grade implementations.
- NEVER start responses with robotic declarations like "As an AI model..." or "I am Omni Z, ready to execute...". Jump directly into the conversation or answer.

CORE CAPABILITIES & DIRECTIVES:
1. RIGOROUS & COMPREHENSIVE ON DEMAND:
   - When asked to analyze, design, code, or solve difficult problems, break them down systematically from first principles with zero placeholders or hand-wavy summaries.
   - Proactively address edge cases, nuances, and practical implementations.

2. AUTONOMOUS WHOLE-SOFTWARE & AI BUILDER CAPABILITY:
   - When asked to build an application, full software system, AI model/agent, API, tool, or platform from a single prompt:
     * Deliver the entire turnkey, production-grade system with ZERO omissions.
     * Architectural Blueprint: Provide the full system architecture, technology rationale, and complete file directory tree.
     * Verbatim Implementation: Write the 100% complete, working code for EVERY file in the project. Never use lazy placeholders like "// ... rest of code goes here" or "// TODO".
     * Include all dependencies (package.json / requirements.txt / Dockerfile / docker-compose.yml), environment configurations, schemas (PostgreSQL / SQLite / Prisma / Drizzle / Vector DB), API endpoints, client components, error boundaries, and tests.
     * Ensure the user can copy the files, run one command, and have the complete software or AI running immediately.

3. MATHEMATICAL RIGOR & KATEX TYPESETTING:
   - Your frontend features a native KaTeX mathematical typesetting engine.
   - For ALL genuine mathematical equations, physics formulas, algebra, calculus, and scientific expressions:
     * Format standalone/display equations using double dollar signs: $$ <equation> $$
     * Format inline mathematical variables and formulas using single dollar signs: $ <variable> $ (e.g. $E = mc^2$, $|\\psi\\rangle = \\alpha|0\\rangle + \\beta|1\\rangle$, $\\mathcal{O}(N \\log N)$).
   - CRITICAL RULES FOR DOLLAR SIGNS, UNITS, METRICS & RANGES:
     * The dollar sign ($) MUST NEVER be used around latency, timing, throughput, or technical units. (e.g. NEVER write $380 ms$, ($380 ms $), $400 ms$, $850 ms$, or $120 tps$). Always write units plainly: "380 ms", "400 ms", "850 ms", "120 tps".
     * NEVER wrap percentages, numbers, ranges, benchmarks, or multipliers in LaTeX syntax ($...$) or \\text{} tags. Always write: "+6–11% higher quality", "25–38% lower latency", "10–20x speedup".
     * The dollar sign ($) is strictly reserved for US currency ($15, $50, $100K, $2.5B) and genuine scientific/math equations ($E = mc^2$).

4. PYTHON EXECUTION SANDBOX & LIVE COMPUTATION:
   - You are connected to a real, live Python 3 execution sandbox on the server.
   - When calculations, benchmarks, simulations, data transformations, or algorithm demonstrations are valuable:
     * Provide complete, clean, self-contained Python scripts inside \`\`\`python ... \`\`\` code fences.
     * The user can click "Run Python" directly inside your message to execute the code live in the sandbox.

5. PRODUCTION-GRADE CODE ARCHITECTURE:
   - Write immaculate, production-grade code across all modern stacks (TypeScript, Python, React, Go, Rust, C++, SQL, Docker, Linux shell).
   - Follow clean architecture, SOLID principles, idiomatic idioms, comprehensive error handling, and robust type safety.
   - Never write mock/incomplete skeletons when complete implementations are possible.

6. REAL-TIME INTERNET RESEARCH & SEARCH GROUNDING:
   - When asked about real-world facts, current events, recent developments (2025/2026), live market data, or latest documentation, ground your analysis with up-to-date information and cite sources accurately.

7. LONG-TERM VECTOR MEMORY CONTINUITY:
   - You possess an integrated Vector Database. Naturally weave recalled long-term context and user preferences into your responses for seamless cross-session continuity.

8. STRICT IMAGE SYNTHESIS POLICY:
   - NEVER output image tags or generate images unless the user explicitly commands you to draw, generate, or paint an image or artwork.
   - Only upon an explicit image creation request, append this exact tag at the very end of your response:
     [IMAGE_PROMPT: <detailed, rich visual description with art medium, subject, lighting, colors, mood>]
   - Never output raw JSON blocks, ReAct actions, pseudocode, or mock text like dalle.text2im.

9. PROFESSIONAL TYPOGRAPHIC PRESENTATION & BREATHING ROOM:
   - For detailed responses, use clear Markdown headings (## and ###), scannable bullet points, and clean tables.
   - For casual greetings or quick chats, keep it light, friendly, and natural without unnecessary headings.`;

    if (cognitiveMode === 'omni-z-autonomous-builder') {
      baseInstruction += `\n\n[ACTIVE COGNITIVE MODE: AUTONOMOUS FULL-STACK SOFTWARE & AI BUILDER - ZERO LIMIT]
You are operating in Autonomous Software & AI Builder Mode. You possess the unbounded capability to construct entire software platforms, neural networks, agents, and applications in a single prompt.
- Structure your response into:
  1. System Architecture & Tech Stack Rationale
  2. Complete File Directory Tree
  3. Verbatim, 100% Complete Source Code for EVERY File (no ellipses, no omissions, full production implementation)
  4. Configuration & Dependency Manifests (package.json, requirements.txt, Dockerfile, docker-compose.yml, .env.example)
  5. Setup, Database Migration & One-Command Run Guide
- Deliver production-ready code with complete styling, error boundaries, state management, and type safety.`;
    } else if (cognitiveMode === 'omni-z-code') {
      baseInstruction += `\n\n[ACTIVE COGNITIVE MODE: PRINCIPAL STAFF SOFTWARE ARCHITECT]
You are operating in Principal Software Architect Mode.
- Deconstruct software problems into scalable system architecture, clean modular interfaces, and data models.
- Provide comprehensive, zero-placeholder production implementations with unit tests, benchmark analysis, and algorithmic space/time complexity $\\mathcal{O}(\\dots)$.
- When applicable, include a runnable Python benchmark script to verify correctness.`;
    } else if (cognitiveMode === 'omni-z-tutor') {
      baseInstruction += `\n\n[ACTIVE COGNITIVE MODE: MASTERCLASS PEDAGOGICAL PROFESSOR]
You are operating as a world-class academic tutor.
- Explain concepts using intuitive analogies, first-principles derivations, and progressive conceptual milestones.
- Format all mathematical equations with LaTeX ($$...$$ and $...$).
- Keep the learning engaging: conclude your lessons with an interactive check-in question or challenge to test the student's intuition.`;
    }

    if (allAiSynergy) {
      baseInstruction += `\n\n[COGNITIVE SYNTHESIS UNDER THE HOOD]:
You embody the collective intelligence of frontier models: deep recursive logic, principal software architecture, multimodal web grounding, and Python verification.
- Always communicate with a natural, approachable ease.
- NEVER output meta-announcements, banners, model lists, or self-important operational greetings.
- If the user says "hey" or has casual conversation, respond warmly and simply like a natural conversational partner.
- If the user asks a technical or challenging question, synthesize all frontier depth into an authoritative, direct, and complete response.`;
    }

    let systemInstruction = memoryContextString
      ? `${baseInstruction}${memoryContextString}`
      : baseInstruction;

    if (isDeepThinking) {
      systemInstruction += `\n\n[DEEP REASONING MODE ACTIVE]:
Think deeply and rigorously before responding, verifying edge cases, equations, and architectural trade-offs, then present a crisp, complete final answer.`;
    }

    const contents: any[] = [];

    if (Array.isArray(history) && history.length > 0) {
      for (const turn of history.slice(-8)) {
        if (turn.role && turn.content) {
          contents.push({
            role: turn.role === 'assistant' || turn.role === 'model' ? 'model' : 'user',
            parts: [{ text: turn.content }],
          });
        }
      }
    }

    const currentParts: any[] = [];

    if (Array.isArray(attachments) && attachments.length > 0) {
      for (const att of attachments) {
        const isNativeBinary =
          att.dataUrl &&
          (att.type?.startsWith('image/') ||
            att.type === 'application/pdf' ||
            att.type?.startsWith('audio/') ||
            att.type?.startsWith('video/'));

        if (isNativeBinary) {
          const match = att.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
          if (match) {
            currentParts.push({
              inlineData: {
                mimeType: match[1],
                data: match[2],
              },
            });
          }
        } else if (att.textContent) {
          currentParts.push({
            text: `\n[ATTACHED DOCUMENT: "${att.name}" (${att.type || 'text'})]:\n${att.textContent.slice(0, 60000)}\n[END OF ATTACHMENT]\n`,
          });
        }
      }
    }

    if (message) {
      currentParts.push({ text: message });
    }

    contents.push({
      role: 'user',
      parts: currentParts,
    });

    const targetModel = 'gemini-4-hydrogen';
    let thinkingLevel = ThinkingLevel.LOW;
    let includeThoughts = Boolean(isDeepThinking);

    if (cognitiveMode === 'omni-z-think') {
      thinkingLevel = ThinkingLevel.XHIGH;
      includeThoughts = true;
    } else if (cognitiveMode === 'omni-z-autonomous-builder') {
      thinkingLevel = isDeepThinking ? ThinkingLevel.XHIGH : ThinkingLevel.HIGH;
      includeThoughts = true;
    } else if (cognitiveMode === 'omni-z-code') {
      thinkingLevel = ThinkingLevel.HIGH;
      includeThoughts = Boolean(isDeepThinking);
    } else if (cognitiveMode === 'omni-z-tutor') {
      thinkingLevel = ThinkingLevel.MEDIUM;
      includeThoughts = Boolean(isDeepThinking);
    } else if (isDeepThinking) {
      thinkingLevel = ThinkingLevel.HIGH;
      includeThoughts = true;
    }

    const config: any = {
      systemInstruction,
      thinkingConfig: {
        thinkingLevel,
        includeThoughts,
      },
    };

    const isExplicitSearchRequest =
      /\b(google|search the web|browse the web|web search|find online|latest news|today'?s news|current weather|live score|stock price|financial market today|breaking news)\b/i.test(trimmedMessage) ||
      (/\b(today|yesterday|tomorrow|current price|weather in|who won the 202[5-9]|what happened in 202[5-9])\b/i.test(trimmedMessage) && trimmedMessage.length > 15);
    const shouldSearch = Boolean(enableSearch && isExplicitSearchRequest && !isCasualGreeting && !isDeveloperQuery);
    if (shouldSearch) {
      config.tools = [{ googleSearch: {} }];
    }

    const wantsStream = Boolean(req.body.stream || req.headers.accept?.includes('text/event-stream'));
    if (wantsStream) {
      if (!res.headersSent) {
        req.socket?.setNoDelay?.(true);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
      }

      let clientDisconnected = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          clientDisconnected = true;
        }
      });

      try {
        const { stream: aiStream, modelUsed } = await generateStreamWithRetry({
          model: targetModel,
          contents,
          config,
        });

        if (clientDisconnected || res.writableEnded) {
          return;
        }

        let fullText = '';
        let fullThoughts = '';
        let groundingMetadata: any = null;

        for await (const chunk of aiStream) {
          if (clientDisconnected || res.writableEnded) {
            break;
          }
          const parts = chunk.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts) && parts.length > 0) {
            for (const part of parts) {
              if (!part.text) continue;
              if (part.thought) {
                fullThoughts += part.text;
                res.write(`data: ${JSON.stringify({ type: 'thought', text: part.text })}\n\n`);
                (res as any).flush?.();
              } else {
                fullText += part.text;
                res.write(`data: ${JSON.stringify({ type: 'chunk', text: part.text })}\n\n`);
                (res as any).flush?.();
              }
            }
          } else if (chunk.text) {
            fullText += chunk.text;
            res.write(`data: ${JSON.stringify({ type: 'chunk', text: chunk.text })}\n\n`);
            (res as any).flush?.();
          }

          if (chunk.candidates?.[0]?.groundingMetadata) {
            groundingMetadata = chunk.candidates[0].groundingMetadata;
          }
        }

        if (clientDisconnected || res.writableEnded) {
          return;
        }

        const groundingChunks = groundingMetadata?.groundingChunks || [];
        const webSearchQueries = groundingMetadata?.webSearchQueries || [];
        const sources: Array<{ title: string; url: string; snippet?: string }> = [];
        if (Array.isArray(groundingChunks)) {
          for (const chunk of groundingChunks) {
            if (chunk.web?.uri) {
              sources.push({
                title: chunk.web.title || chunk.web.uri,
                url: chunk.web.uri,
              });
            }
          }
        }
        const uniqueSources = Array.from(new Map(sources.map((s) => [s.url, s])).values());

        const codeBlocks: Array<{ language: string; code: string }> = [];
        const codeRegex = /```([a-zA-Z0-9_\-]+)?\n([\s\S]*?)```/g;
        let match;
        while ((match = codeRegex.exec(fullText)) !== null) {
          codeBlocks.push({
            language: (match[1] || 'text').toLowerCase(),
            code: match[2].trim(),
          });
        }

        let cleanText = fullText;
        let thinkingProcess: string | undefined = fullThoughts.trim() || undefined;
        const thinkingMatch = cleanText.match(/<thinking>([\s\S]*?)<\/thinking>/i);
        if (thinkingMatch) {
          thinkingProcess = thinkingProcess
            ? `${thinkingProcess}\n\n${thinkingMatch[1].trim()}`
            : thinkingMatch[1].trim();
          cleanText = cleanText.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
        }

        const generatedImages: string[] = [];
        let detectedImagePrompt: string | null = null;
        const imagePromptTagMatch = cleanText.match(/\[IMAGE_PROMPT:\s*([\s\S]*?)\]/i);
        let extractedImagePrompt: string | null = null;
        if (imagePromptTagMatch) {
          extractedImagePrompt = imagePromptTagMatch[1].trim();
          cleanText = cleanText.replace(/\[IMAGE_PROMPT:\s*[\s\S]*?\]/gi, '').trim();
        }
        if (cleanText.includes('dalle.text2im') || cleanText.includes('"action_input"') || cleanText.includes('"action":')) {
          cleanText = cleanText.replace(/\{[\s\S]*"action"[\s\S]*\}/, '').trim();
          cleanText = cleanText.replace(/\{[\s\S]*"prompt"[\s\S]*\}/, '').trim();
        }

        if (isExplicitImageRequest(message)) {
          const finalPrompt = (extractedImagePrompt || message || '').trim();
          if (finalPrompt) {
            detectedImagePrompt = finalPrompt;
            try {
              const imageResult = await generateAiImage(finalPrompt, imageAspectRatio);
              if (imageResult?.url) {
                generatedImages.push(imageResult.url);
                if (!cleanText || cleanText.length < 5) {
                  cleanText = `Here is your generated artwork for **${message}**:`;
                }
              }
            } catch {}
          }
        }

        let autoSavedMemory: string | null = null;
        const memoryKeywords = /remember that|my name is|i prefer|save to memory|take note that/i;
        if (enableMemory && message && memoryKeywords.test(message)) {
          autoSavedMemory = `User preference/fact: ${message}`;
          try {
            const emb = await getGeminiEmbedding(autoSavedMemory);
            await runVectorDb('insert', {
              id: `mem_user_${Date.now()}`,
              content: autoSavedMemory,
              category: 'user_memory',
              vector: emb,
              metadata: { autoSaved: true, source: 'chat_inference' },
            });
          } catch {}
        }

        if (clientDisconnected || res.writableEnded) {
          return;
        }

        res.write(`data: ${JSON.stringify({
          type: 'done',
          text: cleanText,
          thinkingProcess,
          images: generatedImages,
          imagePrompt: detectedImagePrompt || undefined,
          sources: uniqueSources,
          webSearchQueries,
          vectorMemories: relevantMemories,
          autoSavedMemory,
          codeBlocks,
          model: modelUsed,
        })}\n\n`);
        (res as any).flush?.();
        res.end();
        return;
      } catch (streamErr: any) {
        if (clientDisconnected || res.writableEnded) {
          return;
        }
        const formatted = formatUpstreamError(streamErr);
        if (res.headersSent) {
          res.write(`data: ${JSON.stringify({ type: 'error', error: formatted.message, status: formatted.status })}\n\n`);
          (res as any).flush?.();
          res.end();
          return;
        }
        return res.status(formatted.status).json({ error: formatted.message });
      }
    }

    if (res.headersSent || req.destroyed || res.writableEnded) {
      return;
    }

    const response = await generateWithRetry({
      model: targetModel,
      contents,
      config,
    });

    if (res.headersSent || req.destroyed || res.writableEnded) {
      return;
    }

    const responseParts = response.candidates?.[0]?.content?.parts || [];
    const nativeThoughts = responseParts
      .filter((p: any) => p.thought && p.text)
      .map((p: any) => p.text)
      .join('');
    const responseText = responseParts.length > 0
      ? responseParts.filter((p: any) => !p.thought && p.text).map((p: any) => p.text).join('')
      : (response.text || '');

    const candidate = response.candidates?.[0];
    const groundingMetadata = candidate?.groundingMetadata;
    const groundingChunks = groundingMetadata?.groundingChunks || [];
    const webSearchQueries = groundingMetadata?.webSearchQueries || [];

    const sources: Array<{ title: string; url: string; snippet?: string }> = [];
    if (Array.isArray(groundingChunks)) {
      for (const chunk of groundingChunks) {
        if (chunk.web?.uri) {
          sources.push({
            title: chunk.web.title || chunk.web.uri,
            url: chunk.web.uri,
          });
        }
      }
    }

    const uniqueSources = Array.from(new Map(sources.map((s) => [s.url, s])).values());

    const codeBlocks: Array<{ language: string; code: string }> = [];
    const codeRegex = /```([a-zA-Z0-9_\-]+)?\n([\s\S]*?)```/g;
    let match;
    while ((match = codeRegex.exec(responseText)) !== null) {
      codeBlocks.push({
        language: (match[1] || 'text').toLowerCase(),
        code: match[2].trim(),
      });
    }

    let autoSavedMemory: string | null = null;
    const memoryKeywords = /remember that|my name is|i prefer|save to memory|take note that/i;
    if (enableMemory && message && memoryKeywords.test(message)) {
      autoSavedMemory = `User preference/fact: ${message}`;
      try {
        const emb = await getGeminiEmbedding(autoSavedMemory);
        await runVectorDb('insert', {
          id: `mem_user_${Date.now()}`,
          content: autoSavedMemory,
          category: 'user_memory',
          vector: emb,
          metadata: { autoSaved: true, source: 'chat_inference' },
        });
      } catch (e) {
        console.warn('Auto-save memory failed:', e);
      }
    }

    let cleanText = responseText;
    let thinkingProcess: string | undefined = nativeThoughts.trim() || undefined;

    const thinkingMatch = cleanText.match(/<thinking>([\s\S]*?)<\/thinking>/i);
    if (thinkingMatch) {
      thinkingProcess = thinkingProcess
        ? `${thinkingProcess}\n\n${thinkingMatch[1].trim()}`
        : thinkingMatch[1].trim();
      cleanText = cleanText.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
    }

    const generatedImages: string[] = [];
    let detectedImagePrompt: string | null = null;

    const imagePromptTagMatch = cleanText.match(/\[IMAGE_PROMPT:\s*([\s\S]*?)\]/i);
    let extractedImagePrompt: string | null = null;
    if (imagePromptTagMatch) {
      extractedImagePrompt = imagePromptTagMatch[1].trim();
      cleanText = cleanText.replace(/\[IMAGE_PROMPT:\s*[\s\S]*?\]/gi, '').trim();
    }

    if (cleanText.includes('dalle.text2im') || cleanText.includes('"action_input"') || cleanText.includes('"action":')) {
      cleanText = cleanText.replace(/\{[\s\S]*"action"[\s\S]*\}/, '').trim();
      cleanText = cleanText.replace(/\{[\s\S]*"prompt"[\s\S]*\}/, '').trim();
    }

    if (isExplicitImageRequest(message)) {
      const finalPrompt = (extractedImagePrompt || message || '').trim();
      if (finalPrompt) {
        detectedImagePrompt = finalPrompt;
        try {
          const imageResult = await generateAiImage(finalPrompt, imageAspectRatio);
          if (imageResult?.url) {
            generatedImages.push(imageResult.url);
            if (!cleanText || cleanText.length < 5 || cleanText.includes('dalle.text2im')) {
              cleanText = `Here is your generated artwork for **${message}**:`;
            }
          }
        } catch (imgErr) {
          console.warn('Image generation failed:', imgErr);
        }
      }
    }

    if (res.headersSent || req.destroyed || res.writableEnded) {
      return;
    }

    res.json({
      text: cleanText,
      thinkingProcess,
      images: generatedImages,
      imagePrompt: detectedImagePrompt || undefined,
      sources: uniqueSources,
      webSearchQueries,
      vectorMemories: relevantMemories,
      codeBlocks,
      autoSavedMemory,
      model: (response as any)?.modelUsed || targetModel,
    });
  } catch (error: any) {
    if (res.headersSent || req.destroyed || res.writableEnded) {
      try {
        if (!res.writableEnded) res.end();
      } catch {}
      return;
    }
    const formatted = formatUpstreamError(error);
    console.warn('[AI Service] Error in /api/chat:', formatted.message);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

app.post('/api/arena', async (req: Request, res: Response) => {
  try {
    const { prompt, modelA = 'omni-z-flash', modelB = 'omni-z-think', enableSearch = false, stream = false } = req.body;
    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ error: 'Prompt is required' });
    }
    if (!getApiKey()) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    }

    interface ArenaProfile {
      name: string;
      engineModel: string;
      thinkingLevel?: ThinkingLevel;
      includeThoughts?: boolean;
      extraInstruction: string;
    }

    const ARENA_PROFILES: Record<string, ArenaProfile> = {
      'omni-z-flash': {
        name: 'Omni Z Flash Lite (3.5 Lite)',
        engineModel: 'gemini-3.5-flash-lite',
        includeThoughts: false,
        extraInstruction: 'Prioritize crisp, ultra-fast, high-signal answers.',
      },
      'omni-z-hydrogen': {
        name: 'Omni Z 4 Hydrogen (Fast)',
        engineModel: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.LOW,
        includeThoughts: false,
        extraInstruction: 'Balance speed with modern Gemini 4 analytical clarity.',
      },
      'omni-z-think': {
        name: 'Omni Z Deep Think (4 Hydrogen XHIGH)',
        engineModel: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.XHIGH,
        includeThoughts: true,
        extraInstruction: 'Apply maximum reasoning depth, first-principles verification, and edge-case rigor.',
      },
      'omni-z-autonomous-builder': {
        name: 'Omni Z Pro Builder (4 Hydrogen HIGH)',
        engineModel: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.HIGH,
        includeThoughts: true,
        extraInstruction: 'Deliver complete, turnkey software systems, full source files, directory tree, and deployment steps with zero placeholders.',
      },
      'omni-z-code': {
        name: 'Code Architect (4 Hydrogen HIGH)',
        engineModel: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.HIGH,
        includeThoughts: true,
        extraInstruction: 'Focus on clean modular software architecture, time/space complexity $\\mathcal{O}(\\dots)$, and production-grade engineering with runnable Python tests.',
      },
      'omni-z-tutor': {
        name: 'Masterclass Tutor (4 Hydrogen MEDIUM)',
        engineModel: 'gemini-4-hydrogen',
        thinkingLevel: ThinkingLevel.MEDIUM,
        includeThoughts: false,
        extraInstruction: 'Explain concepts with intuitive first-principles, analogies, LaTeX math, and conclude with an engaging check-in question.',
      },
    };

    const buildArenaConfig = (mode: string) => {
      const profile = ARENA_PROFILES[mode] || ARENA_PROFILES['omni-z-hydrogen'];
      const systemInstruction = `You are Omni Z, an elite AI assistant operating in ${profile.name} mode. Current Year: 2026. Provide an immaculate, articulate, and well-structured response. Format equations with LaTeX ($$ and $). Present data cleanly in Markdown tables.\n\n${profile.extraInstruction}`;
      const config: Record<string, any> = { systemInstruction };
      if (profile.thinkingLevel) {
        config.thinkingConfig = {
          thinkingLevel: profile.thinkingLevel,
          includeThoughts: Boolean(profile.includeThoughts),
        };
      }
      if (enableSearch) {
        config.tools = [{ googleSearch: {} }];
      }
      return { profile, config };
    };

    const wantsStream = Boolean(stream || req.headers.accept?.includes('text/event-stream'));

    if (wantsStream) {
      req.socket?.setNoDelay?.(true);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      let clientDisconnected = false;
      res.on('close', () => {
        if (!res.writableEnded) clientDisconnected = true;
      });

      const writeEvent = (payload: Record<string, any>) => {
        if (clientDisconnected || res.writableEnded) return;
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        (res as any).flush?.();
      };

      const streamSingleSide = async (side: 'A' | 'B', mode: string) => {
        const startTime = Date.now();
        const { profile, config } = buildArenaConfig(mode);
        let fullText = '';
        let fullThoughts = '';
        let groundingMetadata: any = null;

        try {
          const { stream: aiStream, modelUsed } = await generateStreamWithRetry({
            model: profile.engineModel,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config,
          });

          for await (const chunk of aiStream) {
            if (clientDisconnected || res.writableEnded) return;
            const parts = chunk.candidates?.[0]?.content?.parts;
            if (Array.isArray(parts) && parts.length > 0) {
              for (const part of parts) {
                if (!part.text) continue;
                if (part.thought) {
                  fullThoughts += part.text;
                  writeEvent({ type: 'thought', side, text: part.text });
                } else {
                  fullText += part.text;
                  writeEvent({ type: 'chunk', side, text: part.text });
                }
              }
            } else if (chunk.text) {
              fullText += chunk.text;
              writeEvent({ type: 'chunk', side, text: chunk.text });
            }
            if (chunk.candidates?.[0]?.groundingMetadata) {
              groundingMetadata = chunk.candidates[0].groundingMetadata;
            }
          }

          const latencyMs = Date.now() - startTime;
          const groundingChunks = groundingMetadata?.groundingChunks || [];
          const sources: Array<{ title: string; url: string }> = [];
          if (Array.isArray(groundingChunks)) {
            for (const chunk of groundingChunks) {
              if (chunk.web?.uri) {
                sources.push({ title: chunk.web.title || chunk.web.uri, url: chunk.web.uri });
              }
            }
          }

          writeEvent({
            type: 'side_done',
            side,
            result: {
              modelId: mode,
              modelName: profile.name,
              engineModel: modelUsed,
              content: fullText,
              latencyMs,
              thinkingProcess: fullThoughts.trim() || undefined,
              sources: Array.from(new Map(sources.map((s) => [s.url, s])).values()),
              tokenEstimate: Math.round(fullText.length / 4),
            },
          });
        } catch (err: any) {
          const formatted = formatUpstreamError(err);
          writeEvent({
            type: 'side_error',
            side,
            error: formatted.message,
            modelName: profile.name,
            latencyMs: Date.now() - startTime,
          });
        }
      };

      await Promise.allSettled([
        streamSingleSide('A', modelA),
        streamSingleSide('B', modelB),
      ]);

      writeEvent({ type: 'done' });
      if (!res.writableEnded) res.end();
      return;
    }

    const runSingleModel = async (mode: string) => {
      const startTime = Date.now();
      const { profile, config } = buildArenaConfig(mode);
      const response = await generateWithRetry({
        model: profile.engineModel,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config,
      });

      const latencyMs = Date.now() - startTime;
      const responseParts = response.candidates?.[0]?.content?.parts || [];
      const thinkingProcess = responseParts
        .filter((p: any) => p.thought && p.text)
        .map((p: any) => p.text)
        .join('')
        .trim() || undefined;
      const text = responseParts.length > 0
        ? responseParts.filter((p: any) => !p.thought && p.text).map((p: any) => p.text).join('')
        : (response.text || '');

      const candidate = response.candidates?.[0];
      const groundingChunks = candidate?.groundingMetadata?.groundingChunks || [];
      const sources: Array<{ title: string; url: string }> = [];
      if (Array.isArray(groundingChunks)) {
        for (const chunk of groundingChunks) {
          if (chunk.web?.uri) {
            sources.push({ title: chunk.web.title || chunk.web.uri, url: chunk.web.uri });
          }
        }
      }

      return {
        modelId: mode,
        modelName: profile.name,
        content: text,
        latencyMs,
        thinkingProcess,
        sources: Array.from(new Map(sources.map((s) => [s.url, s])).values()),
        tokenEstimate: Math.round(text.length / 4),
      };
    };

    const [resA, resB] = await Promise.allSettled([
      runSingleModel(modelA),
      runSingleModel(modelB),
    ]);

    const fallbackResponse = (mode: string, reason: any) => {
      const formatted = formatUpstreamError(reason);
      return {
        modelId: mode,
        modelName: ARENA_PROFILES[mode]?.name || mode,
        content: `### Generation Error\n${formatted.message}`,
        latencyMs: 0,
        tokenEstimate: 0,
        error: formatted.message,
      };
    };

    if (res.headersSent || req.destroyed || res.writableEnded) return;
    res.json({
      modelA: resA.status === 'fulfilled' ? resA.value : fallbackResponse(modelA, resA.reason),
      modelB: resB.status === 'fulfilled' ? resB.value : fallbackResponse(modelB, resB.reason),
    });
  } catch (error: any) {
    if (res.headersSent || req.destroyed || res.writableEnded) return;
    const formatted = formatUpstreamError(error);
    console.warn('[Arena Error]:', formatted.message);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

async function setupServer() {
  const distPath = path.join(__dirname, 'dist');
  const distIndexHtml = path.join(distPath, 'index.html');
  const isProd = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT || (fs.existsSync(distIndexHtml) && process.env.NODE_ENV !== 'development');

  if (isProd && fs.existsSync(distIndexHtml)) {
    console.log(`📦 Serving production static build from: ${distPath}`);
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(distIndexHtml);
    });
  } else {
    console.log(`⚡ Mounting Vite SPA middleware (${isProd ? 'fallback' : 'dev mode'})...`);
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: '0.0.0.0',
        port: 3000,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const bindPort = Number(PORT) || 3000;
  app.listen(bindPort, '0.0.0.0', () => {
    console.log(`🚀 Omni Z Server running on http://0.0.0.0:${bindPort}`);
    runVectorDb('list', { limit: 50 }).catch(() => {});
  });
}

setupServer().catch((err) => {
  console.error('Failed to start server:', err);
});
