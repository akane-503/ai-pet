'use strict';

async function chat({ api, request, system, user, maxTokens = 8000, temperature = 0.2 }) {
  const base = String(api.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
  const payload = { model: api.model || 'deepseek-flash', temperature, max_tokens: maxTokens, thinking: { type: 'disabled' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  // 粘贴来的 Key 带乱码/全角字符时 fetch 只报 ByteString，这里先给出能看懂的错
  if (/[^\x21-\x7e]/.test(String(api.apiKey || '').trim())) throw new Error('DeepSeek Key 含非 ASCII 字符（多半是复制时带了乱码或全角符号），请在设置里重新粘贴');
  const send = () => request(base + '/chat/completions', { method: 'POST', timeoutMs: 180000, headers: { Authorization: 'Bearer ' + String(api.apiKey || '').trim(), 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  let r = await send();
  if (r.status === 400 && /thinking|unknown|invalid/i.test(r.text || '')) { delete payload.thinking; r = await send(); }
  const out = r.data && r.data.choices && r.data.choices[0] && r.data.choices[0].message && r.data.choices[0].message.content;
  if (!r.ok || !out) throw new Error(`DeepSeek ${r.status} ${String(r.text || '').slice(0, 120)}`);
  return out.trim();
}

module.exports = { chat };
