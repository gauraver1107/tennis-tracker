// Server-side proxy for Claude calls. The Anthropic key lives ONLY in the
// Vercel env var ANTHROPIC_API_KEY — never in the browser, repo, or Firestore.
// Model and max_tokens are fixed here, so callers can't run expensive models
// or long generations through this endpoint.
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic(); // reads ANTHROPIC_API_KEY
// claude-sonnet-4-5 was retired on 2026-11-30; every request to it fails.
const MODEL = 'claude-sonnet-5-5';
const TASKS = { parse: 500, ticker: 300 }; // task -> max_tokens (short JSON replies)
const MAX_PROMPT_CHARS = 8000;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const { task, prompt } = req.body || {};
  if (!TASKS[task]) return res.status(400).json({ error: 'Unknown task' });
  if (typeof prompt !== 'string' || !prompt || prompt.length > MAX_PROMPT_CHARS) {
    return res.status(400).json({ error: 'Invalid prompt' });
  }
  try {
    const msg = await client.beta.messages.create({
      model: MODEL,
      max_tokens: TASKS[task],
      // Short structured replies: no extended thinking, low effort — fast and cheap.
      thinking: { type: 'between_tools' },
      output_config: { effort: 'low' },
      // If Sonnet 5.5 declines, the API retries on a fallback model server-side.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }]
    });
    if (msg.stop_reason === 'refusal') {
      return res.status(502).json({ error: 'AI declined this request — try rephrasing' });
    }
    const text = msg.content.find(b => b.type === 'text')?.text || '';
    return res.status(200).json({ text });
  } catch (e) {
    const status = e instanceof Anthropic.APIError && e.status ? e.status : 500;
    const msg = String(e.message || '');
    console.error('Claude proxy error:', status, msg);
    // Short, safe reason for the app to show — never the key or raw upstream details.
    let reason = 'AI service error';
    if (status === 401 || status === 403) reason = 'AI key invalid or disabled — update ANTHROPIC_API_KEY in Vercel';
    else if (/credit balance/i.test(msg)) reason = 'AI out of credits — add credits in Claude Console';
    else if (status === 404) reason = 'AI model unavailable';
    else if (status === 429) reason = 'AI rate limit — try again shortly';
    else if (status === 529 || status >= 500) reason = 'AI temporarily unavailable — try again shortly';
    return res.status(status === 429 ? 429 : 502).json({ error: reason });
  }
}
