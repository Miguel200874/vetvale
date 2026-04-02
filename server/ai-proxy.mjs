/**
 * Proxy local: a chave OPENROUTER_API_KEY fica só aqui (servidor), nunca no browser.
 * Em produção (Vercel), as mesmas rotas vivem em /api/*.js
 */
import cors from 'cors';
import 'dotenv/config';
import express from 'express';
import { getHealthJson, runSummarize } from './openrouter-shared.mjs';

const PORT = Number(process.env.AI_PROXY_PORT || 8787);

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  res.json(getHealthJson());
});

app.post('/api/summarize', async (req, res) => {
  const result = await runSummarize(req.body);
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }
  return res.json(result.data);
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[VetVale] AI proxy http://127.0.0.1:${PORT}`);
});
