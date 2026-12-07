const bands = new Set(['strong', 'category', 'weak', 'none']);
let lastWarning = 0;

export function remoteConfigured() {
  return Boolean(process.env.REMOTE_OLLAMA_URL && process.env.REMOTE_OLLAMA_MODEL);
}

function warn(error) {
  if (Date.now() - lastWarning < 60_000) return;
  lastWarning = Date.now();
  console.warn('远端判分不可用，已使用本地分数：' + error.message);
}

export async function remoteRelationScore(a, b) {
  if (!remoteConfigured()) return null;
  try {
    const endpoint = new URL('/api/generate', process.env.REMOTE_OLLAMA_URL);
    if (!['http:', 'https:'].includes(endpoint.protocol)) {
      throw new Error('远端地址需使用 HTTP 或 HTTPS');
    }
    const timeout = Number(process.env.REMOTE_OLLAMA_TIMEOUT_MS || 8000);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(Number.isFinite(timeout) && timeout > 0 ? timeout : 8000),
      body: JSON.stringify({
        model: process.env.REMOTE_OLLAMA_MODEL,
        system: '你是中文猜词游戏的词语关系判分器。只判断两个词之间最强的一种关系：同义近义、反义、同类或上下位、人物与亲属、事件因果、物品用途、同场景、读音。明确强关联选 strong；普通同类、成员或所属选 category；较弱的主题或场景联系选 weak；基本无关选 none。倾向给有依据的关联较高档位，但不要因任意宽泛共同点把无关词判成 strong。confidence 为 0 到 1 的置信度。只输出符合 JSON schema 的结果。',
        prompt: `词语一：${a}\n词语二：${b}`,
        stream: false,
        format: { type: 'object', properties: {
          band: { type: 'string', enum: [...bands] },
          confidence: { type: 'number', minimum: 0, maximum: 1 }
        }, required: ['band', 'confidence'], additionalProperties: false },
        options: { temperature: 0, num_predict: 80 }
      })
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const payload = await response.json();
    const judgment = JSON.parse(payload.response);
    if (!bands.has(judgment.band) || !Number.isFinite(judgment.confidence) ||
        judgment.confidence < 0 || judgment.confidence > 1) {
      throw new Error('远端响应格式无效');
    }
    if (judgment.confidence < 0.65) return { score: 0, band: judgment.band };
    const score = judgment.band === 'strong' ? 96 + 2 * judgment.confidence :
      judgment.band === 'category' ? 88 + 6 * judgment.confidence :
      judgment.band === 'weak' ? 60 + 20 * judgment.confidence : 0;
    return { score: Math.round(score * 10) / 10, band: judgment.band };
  } catch (error) {
    warn(error);
    return null;
  }
}
