/**
 * Lógica partilhada: proxy local (Express) e Vercel serverless (/api).
 */
const MODEL = process.env.OPENROUTER_MODEL || 'anthropic/claude-3.5-sonnet';

export function getHealthJson() {
  return {
    ok: true,
    hasKey: Boolean(process.env.OPENROUTER_API_KEY),
  };
}

export function extractJsonFromModelText(text) {
  if (!text || typeof text !== 'string') return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      /* continua */
    }
  }
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, unknown>} body - { transcript, patient? }
 * @returns {Promise<{ ok: true, data: { text: string, structured: unknown } } | { ok: false, status: number, error: string }>}
 */
export async function runSummarize(body) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    return {
      ok: false,
      status: 503,
      error: 'Defina OPENROUTER_API_KEY no ambiente (servidor / Vercel).',
    };
  }

  const transcript = String(body?.transcript ?? '').trim();
  if (!transcript) {
    return { ok: false, status: 400, error: 'transcript vazio' };
  }

  const patient =
    body?.patient && typeof body.patient === 'object' && !Array.isArray(body.patient)
      ? body.patient
      : {};
  const pa = String(patient.animal ?? '—').trim() || '—';
  const ps = String(patient.species ?? '—').trim() || '—';
  const po = String(patient.owner ?? '—').trim() || '—';
  const pw = String(patient.weight_kg ?? '').trim();
  const pesoBloc =
    pw && pw !== '—'
      ? `\n- Peso corporal: ${pw} kg → OBRIGATÓRIO usar este peso para calcular ou validar doses (mg/kg, mg/kg/dia, UI/kg, gotas/kg, ml/kg, etc.) na receita e nas notas de cada medicamento. Indica sempre que possível a dose total E a dose unitária por peso.`
      : '\n- Peso corporal: não foi indicado → se sugerires dose por kg, indica que o Méd. Vet. deve confirmar com o peso real.';

  const system = `És um assistente clínico veterinário. Responde em português de Portugal.
Recebes texto de consulta (pode estar desorganizado, com conversas paralelas ou repetições).

Se o bloco «Dados do paciente» incluir peso em kg, esse valor é a referência principal para posologia; nunca ignores o peso quando estiver presente.

Regras OBRIGATÓRIAS para a receita:
- A lista "prescription.items" tem de ter PELO MENOS UM medicamento (nome comercial ou princípio ativo). Nunca devolvas "items" vazio.
- Se na conversa não houver fármaco citado, inclui UMA sugestão terapêutica plausível para o caso (marcada como [SUGESTÃO — confirmar com Méd. Vet.]).
- CONTROLE ESPECIAL: identifica fármacos sujeitos a regime especial (ex.: opioides, tramadol, cetamina, benzodiazepinas, barbitúricos, anfetaminas, canabinoides, alguns psicotrópicos; no Brasil: listas da Portaria 344/98 e similares; em Portugal: medicamentos estupefacientes/psicotrópicos). Para cada um, marca "controlled_special": true e preenche "control_special_note" (ex.: receita em duplicado, notificação à autoridade, retenção de receita, não pode ser substituído).
- Se algum item tiver "controlled_special": true, preenche "has_controlled_special": true e "controlled_general_warning" com um aviso claro no topo (1–3 frases) sobre obrigações legais e assinatura do Médico Veterinário.
- "prescription_text" DEVE ser texto completo para o utilizador: (1) se "has_controlled_special", começa com bloco em maiúsculas:
  ═══ AVISO — MEDICAMENTO(S) DE CONTROLE ESPECIAL ═══
  (texto do controlled_general_warning)
  ═══════════════════════════════════════════════════
  (2) depois RECEITA VETERINÁRIA com itens numerados; (3) cada item com controlo especial repete o aviso curto na linha do medicamento.

Devolve APENAS um objeto JSON válido (sem texto fora do JSON) com esta estrutura exata:
{
  "symptoms": "texto",
  "exams": "texto",
  "diagnosis": "texto",
  "treatment": "texto",
  "summary": "texto",
  "transcript_clean": "transcrição reorganizada (opcional)",
  "prescription": {
    "medications_were_mentioned": true ou false,
    "has_controlled_special": true ou false,
    "controlled_general_warning": "texto se has_controlled_special; senão string vazia",
    "items": [
      {
        "name": "",
        "active_ingredient": "",
        "dosage": "",
        "frequency": "",
        "duration": "",
        "route": "",
        "notes": "",
        "controlled_special": true ou false,
        "control_special_note": "texto obrigatório se controlled_special; senão vazio"
      }
    ],
    "general_instructions": "texto",
    "suggestion_note": "se sugestão genérica, explicar numa linha"
  },
  "prescription_text": "STRING ÚNICA com a receita formatada (avisos de controle especial incluídos conforme regras acima)."
}
Usa "—" onde não houver dados. "items" mínimo 1 elemento.`;

  let httpReferer = 'http://localhost:5173';
  if (process.env.OPENROUTER_SITE_URL) {
    httpReferer = process.env.OPENROUTER_SITE_URL;
  } else if (process.env.VERCEL_URL) {
    httpReferer = `https://${process.env.VERCEL_URL}`;
  }

  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': httpReferer,
        'X-Title': 'VetVale',
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: `Dados do paciente (usa em todo o prontuário e na receita, especialmente posologia por peso):
- Animal: ${pa}
- Espécie: ${ps}
- Tutor: ${po}${pesoBloc}

Transcrição:

${transcript}`,
          },
        ],
        stream: false,
        temperature: 0.2,
      }),
    });

    const data = await r.json();
    if (!r.ok) {
      const msg = data?.error?.message || data?.message || JSON.stringify(data);
      return { ok: false, status: 500, error: msg };
    }

    const text = data.choices?.[0]?.message?.content ?? '';
    const structured = extractJsonFromModelText(text);

    return { ok: true, data: { text, structured } };
  } catch (e) {
    return {
      ok: false,
      status: 500,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
