import './styles.css';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } from 'docx';
import { saveAs } from 'file-saver';
import { createClient } from '@supabase/supabase-js';

const LEGACY_STORAGE_KEY = 'vetvale_consultations_v1';
let activeUserId = null;

function getHistoryKey() {
  return activeUserId ? `vetvale_consultations_v1_${activeUserId}` : 'vetvale_consultations_v1_anon';
}

function migrateAnonToUserLocal(uid) {
  const userKey = `vetvale_consultations_v1_${uid}`;
  if (localStorage.getItem(userKey)) return;
  const anon =
    localStorage.getItem('vetvale_consultations_v1_anon') || localStorage.getItem(LEGACY_STORAGE_KEY);
  if (anon) localStorage.setItem(userKey, anon);
}

const $ = (id) => document.getElementById(id);

const els = {
  statusDot: $('statusDot'),
  statusText: $('statusText'),
  liveTag: $('liveTag'),
  animalName: $('animalName'),
  species: $('species'),
  ownerName: $('ownerName'),
  animalWeight: $('animalWeight'),
  outSymptoms: $('outSymptoms'),
  outExams: $('outExams'),
  outDiagnosis: $('outDiagnosis'),
  outTreatment: $('outTreatment'),
  outSummary: $('outSummary'),
  prescriptionRx: $('prescriptionRx'),
  aiStatus: $('aiStatus'),
  transcriptLive: $('transcriptLive'),
  interimText: $('interimText'),
  manualTranscript: $('manualTranscript'),
  sttHint: $('sttHint'),
  micBtn: $('micBtn'),
  micCaption: $('micCaption'),
  btnStart: $('btnStart'),
  btnPause: $('btnPause'),
  btnResume: $('btnResume'),
  btnFinish: $('btnFinish'),
  btnWord: $('btnWord'),
  btnSaveApp: $('btnSaveApp'),
  btnRxWord: $('btnRxWord'),
  btnRxPrint: $('btnRxPrint'),
  btnAudio: $('btnAudio'),
  syncHint: $('syncHint'),
  historyList: $('historyList'),
  recordAudioFile: $('recordAudioFile'),
  sttBanner: $('sttBanner'),
  btnAiStruct: $('btnAiStruct'),
  voiceGateHint: $('voiceGateHint'),
  appDevNote: $('appDevNote'),
  authEmail: $('authEmail'),
  authPassword: $('authPassword'),
  authLoggedOut: $('authLoggedOut'),
  authLoggedIn: $('authLoggedIn'),
  authUserEmail: $('authUserEmail'),
  btnAuthSignIn: $('btnAuthSignIn'),
  btnAuthSignUp: $('btnAuthSignUp'),
  btnAuthSignOut: $('btnAuthSignOut'),
  authHint: $('authHint'),
  historyTitle: $('historyTitle'),
};

/** @type {SpeechRecognition | null} */
let recognition = null;
let speechSupported = false;

/** @type {MediaStream | null} */
let activeMediaStream = null;

/** @type {MediaRecorder | null} */
let mediaRecorder = null;
const audioChunks = [];
let audioBlob = null;

const speechLines = [];
let interimBuffer = '';

let sessionState = 'idle';
let finalizedPayload = null;

/** @type {ReturnType<typeof setTimeout> | null} */
let watchdogTimer = null;
let sttDiagNote = '—';
let noSpeechCount = 0;
/** Depois de «Estruturar com IA», a heurística local não sobrescreve os campos. */
let aiFieldsLocked = false;

let realtimeChannel = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let cloudPushTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let syncDebounceTimer = null;

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseAnon ? createClient(supabaseUrl, supabaseAnon) : null;

/** Sessão Supabase em cache (microfone só com conta quando há projeto configurado). */
let cachedAuthSession = null;

const SPEECH_LANG = 'pt-BR';

function voiceAllowed() {
  return !supabase || !!cachedAuthSession;
}

function applyShellFromSession(session) {
  const gate = $('loginGate');
  const shell = $('appShell');
  if (!gate || !shell) return;
  if (!supabase) {
    gate.hidden = true;
    gate.setAttribute('aria-hidden', 'true');
    shell.hidden = false;
    shell.removeAttribute('aria-hidden');
    return;
  }
  const ok = !!session;
  gate.hidden = ok;
  gate.setAttribute('aria-hidden', ok ? 'true' : 'false');
  shell.hidden = !ok;
  if (ok) {
    shell.removeAttribute('aria-hidden');
    if (els.authPassword) els.authPassword.value = '';
  } else {
    shell.setAttribute('aria-hidden', 'true');
  }
}

function updateVoiceGateHint() {
  const el = $('voiceGateHint');
  if (!el) return;
  if (!supabase) {
    el.textContent = 'Transcrição por voz em português (Brasil).';
    return;
  }
  el.textContent = cachedAuthSession
    ? 'Transcrição por voz em português (Brasil).'
    : 'Inicie sessão para usar o microfone e a transcrição automática.';
}

function speechRecognitionConstructor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition;
}

function refreshSttDiag() {
  /* Diagnóstico técnico removido da interface (entrega). */
}

function updateSttBanner() {
  const b = els.sttBanner;
  if (!b) return;
  if (!window.isSecureContext) {
    b.hidden = false;
    b.innerHTML =
      '<strong>Sem transcrição automática neste endereço.</strong> O Chrome só permite voz em <strong>HTTPS</strong> ou <code>http://localhost</code>. Corra <code>npm run dev</code> e abra <code>https://localhost:5173</code> (aceite o certificado) ou <code>https://&lt;IP da máquina&gt;:5173</code> na rede local. <strong>Não use</strong> <code>http://192.168…</code> sem HTTPS.';
    return;
  }
  if (!speechRecognitionConstructor()) {
    b.hidden = false;
    b.textContent = 'Use Chrome ou Edge — este browser não expõe a API de reconhecimento de voz.';
    return;
  }
  if (!speechSupported) {
    b.hidden = false;
    b.textContent = 'Transcrição indisponível neste ambiente.';
    return;
  }
  b.hidden = true;
}

function setFieldContent(el, text) {
  if (!el) return;
  const v = text ?? '';
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    el.value = v;
  } else {
    el.textContent = v;
  }
}

function getFieldContent(el) {
  if (!el) return '';
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    return el.value;
  }
  return el.textContent;
}

function toggleFilledClass(el) {
  if (!el) return;
  const t = getFieldContent(el).trim();
  el.classList.toggle('filled', t !== '' && t !== '—');
}

function extractJsonFromClient(text) {
  if (!text || typeof text !== 'string') return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      /* */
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

function formatPrescriptionFromStructured(p) {
  if (!p || typeof p !== 'object') return '';
  let out = '';

  if (p.has_controlled_special && String(p.controlled_general_warning || '').trim()) {
    out +=
      '═══ AVISO — MEDICAMENTO(S) DE CONTROLE ESPECIAL ═══\n' +
      String(p.controlled_general_warning).trim() +
      '\n═══════════════════════════════════════════════════\n\n';
  }

  out += 'RECEITA VETERINÁRIA (rascunho — revisão obrigatória pelo Méd. Vet.)\n\n';

  if (p.medications_were_mentioned === false) {
    out += '[SUGESTÃO — confirmar com Méd. Vet.]\n\n';
  }
  if (p.suggestion_note) {
    out += `${p.suggestion_note}\n\n`;
  }

  const items = Array.isArray(p.items) && p.items.length ? p.items : [];
  if (items.length === 0) {
    out += '1) [Indicar pelo menos um fármaco após avaliação clínica — Méd. Vet.]\n\n';
  } else {
    items.forEach((it, i) => {
      const cs = it.controlled_special === true;
      if (cs) {
        out += `⚠ CONTROLE ESPECIAL — ${it.control_special_note || 'Cumprir legislação vigente (receita, notificação, retenção).'}\n`;
      }
      out += `${i + 1}) ${it.name || 'Medicamento'}\n`;
      if (it.active_ingredient) out += `   Substância: ${it.active_ingredient}\n`;
      out += `   Posologia: ${it.dosage || '—'}\n`;
      out += `   Frequência: ${it.frequency || '—'}\n`;
      out += `   Duração: ${it.duration || '—'}\n`;
      if (it.route) out += `   Via: ${it.route}\n`;
      if (it.notes) out += `   Notas: ${it.notes}\n`;
      out += '\n';
    });
  }

  if (p.general_instructions) {
    out += 'Instruções gerais:\n';
    out += p.general_instructions;
    out += '\n';
  }
  return out.trim();
}

function setAiStatus(text, kind = '') {
  if (!els.aiStatus) return;
  els.aiStatus.textContent = text;
  if (kind) {
    els.aiStatus.dataset.kind = kind;
  } else {
    delete els.aiStatus.dataset.kind;
  }
}

function applyAiStructured(s) {
  if (!s || typeof s !== 'object') return;
  const set = (k, el) => {
    const v = s[k];
    if (v != null && String(v).trim()) {
      setFieldContent(el, String(v).trim());
      el.classList.add('filled');
    }
  };
  set('symptoms', els.outSymptoms);
  set('exams', els.outExams);
  set('diagnosis', els.outDiagnosis);
  set('treatment', els.outTreatment);
  set('summary', els.outSummary);

  if (s.transcript_clean && String(s.transcript_clean).trim()) {
    els.manualTranscript.value = String(s.transcript_clean).trim();
  }

  let rxText = '';
  if (s.prescription_text && String(s.prescription_text).trim()) {
    rxText = String(s.prescription_text).trim();
  } else if (s.prescription) {
    rxText = formatPrescriptionFromStructured(s.prescription);
  }
  if (rxText && els.prescriptionRx) {
    setFieldContent(els.prescriptionRx, rxText);
    els.prescriptionRx.classList.add('filled');
  }

  aiFieldsLocked = true;
}

async function checkAiBackend() {
  try {
    const r = await fetch('/api/health');
    const d = await r.json();
    if (!d.ok) throw new Error('health');
    if (!d.hasKey) {
      setAiStatus('Configure OPENROUTER_API_KEY no ficheiro .env (raiz do projeto) para a IA funcionar.', 'warn');
    }
  } catch {
    setAiStatus('Servidor IA inativo. Corra npm run dev (inicia o proxy na porta 8787 com o Vite).', 'warn');
  }
}

async function summarizeWithOpenRouter() {
  const transcript = getCombinedText();
  if (!transcript.trim()) {
    setAiStatus('Adicione transcrição ou texto no campo manual antes.', 'err');
    return;
  }
  if (!els.btnAiStruct) return;
  const btnLabel = els.btnAiStruct.textContent;
  els.btnAiStruct.disabled = true;
  els.btnAiStruct.textContent = 'A processar…';
  setAiStatus('A contactar OpenRouter…', '');
  els.sttHint.textContent = 'A processar com IA…';

  try {
    const r = await fetch('/api/summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript, patient: patientContextForAi() }),
    });
    const raw = await r.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`Resposta inválida (não é JSON). Servidor a correr? ${raw.slice(0, 120)}`);
    }
    if (!r.ok) {
      throw new Error(data.error || `HTTP ${r.status}`);
    }

    let s = data.structured;
    if (!s && data.text) {
      s = extractJsonFromClient(data.text);
    }
    if (!s || typeof s !== 'object') {
      if (data.text && String(data.text).trim()) {
        setFieldContent(els.outSummary, String(data.text).trim());
        els.outSummary.classList.add('filled');
        aiFieldsLocked = true;
        setAiStatus('A IA devolveu texto sem JSON. Copie ou ajuste o resumo manualmente.', 'warn');
        els.sttHint.textContent = 'Resposta em texto livre — revise o resumo.';
        return;
      }
      throw new Error('Não foi possível interpretar JSON da IA.');
    }

    applyAiStructured(s);
    setAiStatus('Pronto: prontuário e receita preenchidos — edite ou apague o que precisar.', 'ok');
    els.sttHint.textContent = 'IA aplicada. Pode alterar qualquer campo à mão antes de finalizar.';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setAiStatus(
      `${msg} Use npm run dev e OPENROUTER_API_KEY no .env.`,
      'err',
    );
    els.sttHint.textContent = 'Falha na IA — ver mensagem acima do botão.';
  } finally {
    els.btnAiStruct.disabled = false;
    els.btnAiStruct.textContent = btnLabel;
  }
}

function clearWatchdog() {
  if (watchdogTimer != null) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

function scheduleWatchdog() {
  clearWatchdog();
  watchdogTimer = setTimeout(() => {
    watchdogTimer = null;
    if (sessionState !== 'recording') return;
    if (speechLines.length > 0 || interimBuffer.trim().length > 0) return;
    sttDiagNote =
      'Aviso: 9s sem texto — fale mais alto, confirme a internet e que abriu com https://';
    refreshSttDiag();
    els.sttHint.textContent =
      'Nada foi transcrito. Use https:// (não http em IP na rede). Fale perto do microfone e verifique a ligação.';
  }, 9000);
}

function stopActiveMediaStream() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.stop();
    } catch {
      /* */
    }
  }
  mediaRecorder = null;
  if (activeMediaStream) {
    activeMediaStream.getTracks().forEach((t) => t.stop());
    activeMediaStream = null;
  }
}

/**
 * Nova instância por consulta evita estado preso no Chrome; `rec` fecha nos handlers.
 */
function spawnSpeechRecognition() {
  const SR = speechRecognitionConstructor();
  if (!SR) return null;

  const rec = new SR();
  rec.lang = SPEECH_LANG;
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onstart = () => {
    sttDiagNote = 'STT iniciado — à espera de fala (serviço Google na nuvem)';
    refreshSttDiag();
    els.sttHint.textContent =
      'A ouvir — fale com clareza. O Chrome envia o áudio ao serviço de voz (internet).';
    els.micCaption.textContent = 'Reconhecimento de voz ativo.';
  };

  rec.onresult = (event) => {
    let interim = '';
    let gotFromLoop = false;

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const alt = res[0];
      if (!alt) continue;
      const text = alt.transcript || '';
      if (res.isFinal) {
        const t = text.trim();
        if (t && speechLines[speechLines.length - 1] !== t) {
          speechLines.push(t);
          gotFromLoop = true;
        }
      } else {
        interim += text;
        if (text.trim()) gotFromLoop = true;
      }
    }

    if (!gotFromLoop && event.results.length > 0) {
      const last = event.results[event.results.length - 1];
      const alt = last[0];
      if (alt) {
        const txt = (alt.transcript || '').trim();
        if (last.isFinal && txt && speechLines[speechLines.length - 1] !== txt) {
          speechLines.push(txt);
        } else if (!last.isFinal && txt) {
          interim = txt;
        }
      }
    }

    interimBuffer = interim.trim();
    sttDiagNote = 'áudio recebido do serviço de voz';
    refreshSttDiag();
    renderTranscript();
    scheduleParse();
  };

  rec.onerror = (e) => {
    const code = e.error;
    console.warn('SpeechRecognition', code);

    if (code === 'no-speech') {
      noSpeechCount++;
      sttDiagNote = `no-speech (${noSpeechCount}x) — o Chrome não detetou fala útil. Fale mais alto, mais perto, ou o microfone de entrada está baixo/mudo no Windows.`;
      refreshSttDiag();
      if (noSpeechCount >= 2) {
        els.sttHint.textContent =
          'O serviço de voz não está a receber frases. Em Definições → Som → Entrada confira o microfone e o volume; verifique a rede.';
      }
      return;
    }

    sttDiagNote = `erro: ${code}`;
    refreshSttDiag();
    const hints = {
      'not-allowed':
        'Microfone bloqueado. Clique no cadeado na barra do browser → permitir microfone, ou definições do Windows → Privacidade → Microfone.',
      'audio-capture':
        'Não foi possível capturar áudio. Verifique o microfone e se outra app não está a usá-lo.',
      network:
        'Erro de rede. O reconhecimento de voz do Chrome precisa de internet.',
      'service-not-allowed':
        'Serviço de voz não permitido. Tente outro browser (Chrome ou Edge).',
      aborted: '',
    };
    const msg = hints[code];
    if (msg) {
      els.sttHint.textContent = msg;
    }
  };

  rec.onnomatch = () => {
    sttDiagNote = 'onnomatch: sem correspondência; continue a falar';
    refreshSttDiag();
  };

  rec.onend = () => {
    if (sessionState !== 'recording') return;
    if (recognition !== rec) return;
    setTimeout(() => {
      try {
        if (sessionState === 'recording' && recognition === rec) {
          rec.start();
        }
      } catch (err) {
        console.warn('reinício STT', err);
      }
    }, 200);
  };

  return rec;
}

function initSpeech() {
  if (!speechRecognitionConstructor()) {
    speechSupported = false;
    els.sttHint.textContent =
      'Este browser não suporta reconhecimento de voz. Use Chrome ou Edge no Windows, ou escreva no campo manual.';
    sttDiagNote = 'Web Speech API não disponível neste browser';
    refreshSttDiag();
    updateSttBanner();
    return;
  }

  if (!window.isSecureContext) {
    speechSupported = false;
    els.sttHint.textContent =
      'Contexto não seguro — a transcrição por voz fica bloqueada. Use npm run dev e abra https://localhost:5173 (aceite o certificado).';
    sttDiagNote = 'contexto inseguro (use https:// ou localhost)';
    refreshSttDiag();
    updateSttBanner();
    return;
  }

  speechSupported = true;
  sttDiagNote = 'pronta — clique em Iniciar consulta';
  refreshSttDiag();
  updateSttBanner();
}

let parseTimer = null;
function scheduleParse() {
  clearTimeout(parseTimer);
  parseTimer = setTimeout(() => applyStructured(), 280);
}

function getCombinedText() {
  const spoken = speechLines.join('\n');
  const manual = els.manualTranscript.value.trim();
  if (!spoken) return manual;
  if (!manual) return spoken;
  return `${spoken}\n\n${manual}`;
}

function organizeFromTranscript(text) {
  const raw = text.trim();
  if (!raw) {
    return {
      symptoms: '—',
      exams: '—',
      diagnosis: '—',
      treatment: '—',
      summary: '—',
    };
  }

  const chunks = splitIntoChunks(raw);
  const symptoms = [];
  const exams = [];
  const diagnosis = [];
  const treatment = [];
  const other = [];

  const reSym =
    /(sintoma|queixa|apresenta|v[oó]mito|diarreia|apatia|febri|febre|tosse|les[aã]o|dor\b|perda de peso|anorexia|letargia|espirro|secre[cç][aã]o)/i;
  const reExam =
    /(exame\b|hemograma|bioquimica|bioqu[ií]mica|raio\s*-?\s*x|radiografia|ultrassom|ecografia|ur[ií]n|fezes|teste|pun[cç][aã]o|ecg|citologia)/i;
  const reDiag = /(diagn[oó]stico|conclus[aã]o|parece ser|suspeita|prov[aá]vel|diferencial)/i;
  const reTreat =
    /(tratamento|medica[cç][aã]o|prescrever|antibi[oó]tico|anti\s*-?inflamat|fluidoterapia|soro|reposi[cç][aã]o|diet[aã]|cirurgia|dipirona|metronidazol|meloxicam)/i;

  for (const chunk of chunks) {
    const c = chunk.trim();
    if (!c) continue;
    if (reDiag.test(c)) diagnosis.push(c);
    else if (reTreat.test(c)) treatment.push(c);
    else if (reExam.test(c)) exams.push(c);
    else if (reSym.test(c)) symptoms.push(c);
    else other.push(c);
  }

  if (other.length) {
    symptoms.push('Observações: ' + other.join(' '));
  }

  const summary = buildSummary({ symptoms, exams, diagnosis, treatment });

  return {
    symptoms: joinOrDash(symptoms),
    exams: joinOrDash(exams),
    diagnosis: joinOrDash(diagnosis),
    treatment: joinOrDash(treatment),
    summary,
  };
}

function splitIntoChunks(text) {
  const bySentence = text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (bySentence.length > 1) return bySentence;
  return text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
}

function joinOrDash(arr) {
  if (!arr.length) return '—';
  return arr.join('\n');
}

function buildSummary({ symptoms, exams, diagnosis, treatment }) {
  const blocks = [];
  if (symptoms.length) blocks.push(`1) Queixa e sintomas\n${symptoms.join('\n')}`);
  if (exams.length) blocks.push(`2) Exames e provas\n${exams.join('\n')}`);
  if (diagnosis.length) blocks.push(`3) Diagnóstico\n${diagnosis.join('\n')}`);
  if (treatment.length) blocks.push(`4) Plano terapêutico\n${treatment.join('\n')}`);
  return blocks.join('\n\n') || '—';
}

function applyStructured() {
  if (aiFieldsLocked) {
    return;
  }
  const data = organizeFromTranscript(getCombinedText());
  setFieldContent(els.outSymptoms, data.symptoms);
  setFieldContent(els.outExams, data.exams);
  setFieldContent(els.outDiagnosis, data.diagnosis);
  setFieldContent(els.outTreatment, data.treatment);
  setFieldContent(els.outSummary, data.summary);
  toggleFilledClass(els.outSymptoms);
  toggleFilledClass(els.outExams);
  toggleFilledClass(els.outDiagnosis);
  toggleFilledClass(els.outTreatment);
  toggleFilledClass(els.outSummary);
}

function renderTranscript() {
  els.transcriptLive.innerHTML = speechLines
    .map((line, i) => `<div class="transcript-line" data-i="${i}">${escapeHtml(line)}</div>`)
    .join('');
  els.interimText.textContent = interimBuffer ? `… ${interimBuffer}` : '';
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function getWeightKgForPayload() {
  const v = els.animalWeight?.value?.trim() ?? '';
  return v.length ? v : '—';
}

/** Texto para documentos: "12,5 kg" ou "—" */
function formatWeightLine(p) {
  const dom = els.animalWeight?.value?.trim() ?? '';
  if (dom.length) return `${dom} kg`;
  const stored = p?.weight_kg;
  if (stored != null && String(stored).trim() !== '' && String(stored).trim() !== '—') {
    return `${String(stored).trim()} kg`;
  }
  return '—';
}

function patientContextForAi() {
  return {
    animal: els.animalName.value.trim() || '—',
    species: els.species.value.trim() || '—',
    owner: els.ownerName.value.trim() || '—',
    weight_kg: els.animalWeight?.value?.trim() || '',
  };
}

function setSessionUI() {
  const rec = sessionState === 'recording';
  const pause = sessionState === 'paused';
  const canVoice = voiceAllowed();
  els.statusDot.className = 'dot ' + (rec ? 'dot-rec' : pause ? 'dot-pause' : 'dot-idle');
  els.statusText.textContent =
    sessionState === 'idle'
      ? 'Pronto para iniciar'
      : rec
        ? 'A gravar e transcrever'
        : pause
          ? 'Em pausa'
          : 'Consulta terminada';
  els.liveTag.textContent = rec ? 'AO VIVO' : pause ? 'PAUSA' : '—';
  els.micBtn.classList.toggle('active', rec || pause);
  els.micBtn.disabled = sessionState === 'idle';
  if (rec) {
    els.micCaption.textContent = 'A escutar… fale com naturalidade.';
  } else if (pause) {
    els.micCaption.textContent = 'Em pausa — retome quando quiser.';
  } else if (sessionState === 'idle') {
    els.micCaption.textContent = canVoice
      ? 'Clique em «Iniciar consulta» para ativar o microfone.'
      : 'Inicie sessão para usar o microfone e a transcrição.';
  } else {
    els.micCaption.textContent = 'Consulta finalizada.';
  }

  const blockStart = rec || pause || (sessionState === 'idle' && !canVoice);
  els.btnStart.disabled = blockStart;
  els.btnPause.disabled = !rec;
  els.btnResume.disabled = !pause;
  els.btnFinish.disabled = sessionState !== 'recording' && sessionState !== 'paused';

  const canExport = sessionState === 'done' && finalizedPayload;
  els.btnWord.disabled = !canExport;
  els.btnSaveApp.disabled = !canExport;
  if (els.btnRxWord) els.btnRxWord.disabled = !canExport;
  if (els.btnRxPrint) els.btnRxPrint.disabled = !canExport;
  els.btnAudio.disabled = !audioBlob;

  if (els.recordAudioFile) {
    els.recordAudioFile.disabled = sessionState !== 'idle' || !canVoice;
  }
  updateVoiceGateHint();
}

/**
 * O Web Speech API exige que recognition.start() seja chamado de forma síncrona
 * no mesmo “turno” do clique do utilizador. Se usar await getUserMedia() antes,
 * o Chrome deixa de considerar gesto válido e o microfone “não ouve”.
 */
function startConsultation() {
  if (supabase && !cachedAuthSession) {
    if (els.sttHint) els.sttHint.textContent = 'Inicie sessão para gravar por voz.';
    return;
  }
  clearWatchdog();
  noSpeechCount = 0;
  sttDiagNote = 'a iniciar…';
  refreshSttDiag();

  speechLines.length = 0;
  interimBuffer = '';
  audioChunks.length = 0;
  audioBlob = null;
  finalizedPayload = null;
  els.manualTranscript.value = '';
  setFieldContent(els.outSymptoms, '—');
  setFieldContent(els.outExams, '—');
  setFieldContent(els.outDiagnosis, '—');
  setFieldContent(els.outTreatment, '—');
  setFieldContent(els.outSummary, '—');
  if (els.prescriptionRx) {
    setFieldContent(els.prescriptionRx, '');
    els.prescriptionRx.classList.remove('filled');
  }
  aiFieldsLocked = false;
  renderTranscript();
  applyStructured();

  stopActiveMediaStream();

  sessionState = 'recording';

  if (speechSupported) {
    if (recognition) {
      try {
        recognition.abort();
      } catch {
        /* */
      }
    }
    recognition = spawnSpeechRecognition();
    if (!recognition) {
      els.sttHint.textContent = 'Não foi possível criar o reconhecimento de voz.';
      sessionState = 'idle';
      setSessionUI();
      return;
    }
    try {
      recognition.start();
      scheduleWatchdog();
    } catch (err) {
      console.warn(err);
      els.sttHint.textContent =
        'Não foi possível iniciar o reconhecimento de voz. Feche outros separadores que usem o microfone e tente outra vez.';
      sttDiagNote = `falha ao iniciar STT: ${String(err)}`;
      refreshSttDiag();
      sessionState = 'idle';
      recognition = null;
      setSessionUI();
      return;
    }
  } else {
    els.sttHint.textContent =
      'Reconhecimento de voz indisponível. Abra com https:// (npm run dev) ou escreva no campo manual.';
    sttDiagNote = 'STT não ativo — só texto manual';
    refreshSttDiag();
  }

  setSessionUI();

  const wantAudioFile = els.recordAudioFile?.checked === true;
  if (wantAudioFile) {
    setTimeout(() => void startMediaRecorder(), 700);
  }
}

async function startMediaRecorder() {
  if (sessionState !== 'recording' && sessionState !== 'paused') {
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    activeMediaStream = stream;
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      activeMediaStream = null;
      if (audioChunks.length) {
        audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
      }
    };
    mediaRecorder.start(1000);
  } catch (e) {
    console.warn(e);
    els.sttHint.textContent =
      'Gravação .webm não iniciou (permissões ou microfone ocupado). A transcrição continua.';
  }
}

function pauseConsultation() {
  clearWatchdog();
  sessionState = 'paused';
  if (recognition) {
    try {
      recognition.stop();
    } catch {
      /* */
    }
  }
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.pause();
  }
  setSessionUI();
}

function resumeConsultation() {
  sessionState = 'recording';
  if (mediaRecorder && mediaRecorder.state === 'paused') {
    mediaRecorder.resume();
  }
  if (speechSupported && recognition) {
    try {
      recognition.start();
      scheduleWatchdog();
    } catch {
      /* */
    }
  }
  setSessionUI();
}

function finishConsultation() {
  clearWatchdog();
  sessionState = 'done';
  if (recognition) {
    try {
      recognition.stop();
    } catch {
      /* */
    }
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.stop();
    } catch {
      /* */
    }
    mediaRecorder = null;
  } else if (activeMediaStream) {
    activeMediaStream.getTracks().forEach((t) => t.stop());
    activeMediaStream = null;
  }
  if (!audioBlob && audioChunks.length) {
    audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
  }

  if (!aiFieldsLocked && getCombinedText().trim()) {
    applyStructured();
  }
  const structured = {
    symptoms: getFieldContent(els.outSymptoms),
    exams: getFieldContent(els.outExams),
    diagnosis: getFieldContent(els.outDiagnosis),
    treatment: getFieldContent(els.outTreatment),
    summary: getFieldContent(els.outSummary),
    prescription_text: els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '',
  };
  finalizedPayload = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    client_updated_at: new Date().toISOString(),
    animal: els.animalName.value.trim() || '—',
    species: els.species.value.trim() || '—',
    owner: els.ownerName.value.trim() || '—',
    weight_kg: getWeightKgForPayload(),
    transcript: getCombinedText(),
    structured,
  };
  setSessionUI();
  void upsertConsultationRecord(finalizedPayload);
}

/** Uma linha por parágrafo — o docx precisa de TextRun({ text }) explícito. */
function paragraphsFromMultiline(text) {
  const raw = text == null || String(text).trim() === '' ? '—' : String(text);
  return raw.split(/\r?\n/).map(
    (line) =>
      new Paragraph({
        children: [new TextRun({ text: line.length ? line : ' ' })],
      }),
  );
}

function sectionWithHeading(title, bodyText) {
  return [new Paragraph({ text: title, heading: HeadingLevel.HEADING_2 }), ...paragraphsFromMultiline(bodyText)];
}

async function exportWord() {
  if (!finalizedPayload) return;
  const p = finalizedPayload;
  const animal = els.animalName?.value?.trim() || p.animal || '—';
  const species = els.species?.value?.trim() || p.species || '—';
  const owner = els.ownerName?.value?.trim() || p.owner || '—';
  const weightLine = formatWeightLine(p);
  const s = {
    summary: getFieldContent(els.outSummary),
    symptoms: getFieldContent(els.outSymptoms),
    exams: getFieldContent(els.outExams),
    diagnosis: getFieldContent(els.outDiagnosis),
    treatment: getFieldContent(els.outTreatment),
    prescription: els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '',
  };
  const transcript = getCombinedText() || p.transcript || '—';

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: 'VetVale — Prontuário de consulta', bold: true, size: 32 }),
            ],
          }),
          new Paragraph({ children: [new TextRun({ text: '' })] }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Paciente: ', bold: true }),
              new TextRun({ text: animal }),
              new TextRun({ text: '    Espécie: ', bold: true }),
              new TextRun({ text: species }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Tutor: ', bold: true }),
              new TextRun({ text: owner }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Peso: ', bold: true }),
              new TextRun({ text: weightLine }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Data: ', bold: true }),
              new TextRun({ text: new Date(p.createdAt).toLocaleString('pt-BR') }),
            ],
          }),
          ...sectionWithHeading('Resumo organizado', s.summary),
          ...sectionWithHeading('Sintomas / queixa', s.symptoms),
          ...sectionWithHeading('Exames / provas', s.exams),
          ...sectionWithHeading('Diagnóstico', s.diagnosis),
          ...sectionWithHeading('Tratamento', s.treatment),
          ...sectionWithHeading('Receita veterinária (rascunho)', s.prescription),
          ...sectionWithHeading('Transcrição integral', transcript),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const safe = animal.replace(/[^\w\-]+/g, '_');
  saveAs(blob, `vetvale_prontuario_${safe}_${Date.now()}.docx`);
}

async function exportPrescriptionWord() {
  if (!finalizedPayload) return;
  const p = finalizedPayload;
  const animal = els.animalName?.value?.trim() || p.animal || '—';
  const species = els.species?.value?.trim() || p.species || '—';
  const owner = els.ownerName?.value?.trim() || p.owner || '—';
  const weightLine = formatWeightLine(p);
  const rx = els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '';

  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: 'Receita veterinária (rascunho)', bold: true, size: 32 }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'VetVale — sujeito a revisão e assinatura pelo Médico Veterinário.', italics: true }),
            ],
          }),
          new Paragraph({ children: [new TextRun({ text: '' })] }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Paciente: ', bold: true }),
              new TextRun({ text: animal }),
              new TextRun({ text: '  |  Espécie: ', bold: true }),
              new TextRun({ text: species }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Tutor: ', bold: true }),
              new TextRun({ text: owner }),
              new TextRun({ text: '  |  Peso: ', bold: true }),
              new TextRun({ text: weightLine }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Data: ', bold: true }),
              new TextRun({ text: new Date(p.createdAt).toLocaleString('pt-BR') }),
            ],
          }),
          new Paragraph({ children: [new TextRun({ text: '' })] }),
          ...paragraphsFromMultiline(rx),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const safe = animal.replace(/[^\w\-]+/g, '_');
  saveAs(blob, `vetvale_receita_${safe}_${Date.now()}.docx`);
}

function printPrescription() {
  if (!finalizedPayload) return;
  const animal = els.animalName?.value?.trim() || finalizedPayload.animal || '—';
  const species = els.species?.value?.trim() || finalizedPayload.species || '—';
  const owner = els.ownerName?.value?.trim() || finalizedPayload.owner || '—';
  const weightLine = formatWeightLine(finalizedPayload);
  const rx = els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '—';
  const when = new Date(finalizedPayload.createdAt).toLocaleString('pt-BR');

  const w = window.open('', '_blank');
  if (!w) {
    els.syncHint.textContent = 'Permita janelas emergentes para imprimir.';
    return;
  }
  w.document.write(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Receita veterinária</title>
  <style>
    body { font-family: "Segoe UI", system-ui, sans-serif; max-width: 640px; margin: 24px auto; padding: 16px; line-height: 1.45; color: #1a2e28; }
    h1 { font-size: 1.25rem; margin: 0 0 8px; }
    .meta { font-size: 0.9rem; margin-bottom: 16px; color: #444; }
    pre { white-space: pre-wrap; font-family: inherit; margin: 0; border-top: 1px solid #ccc; padding-top: 12px; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <h1>Receita veterinária (rascunho)</h1>
  <p class="meta"><strong>Paciente:</strong> ${escapeHtml(animal)} &nbsp;|&nbsp; <strong>Espécie:</strong> ${escapeHtml(species)}<br/>
  <strong>Tutor:</strong> ${escapeHtml(owner)} &nbsp;|&nbsp; <strong>Peso:</strong> ${escapeHtml(weightLine)} &nbsp;|&nbsp; <strong>Data:</strong> ${escapeHtml(when)}</p>
  <p style="font-size:0.85rem;color:#666;">Revisão obrigatória pelo Médico Veterinário responsável.</p>
  <pre>${escapeHtml(rx)}</pre>
</body>
</html>`);
  w.document.close();
  w.focus();
  setTimeout(() => {
    w.print();
  }, 200);
}

function snapshotFinalizedFromDom() {
  if (!finalizedPayload) return null;
  return {
    id: finalizedPayload.id,
    createdAt: finalizedPayload.createdAt ?? new Date().toISOString(),
    client_updated_at: new Date().toISOString(),
    animal: els.animalName.value.trim() || '—',
    species: els.species.value.trim() || '—',
    owner: els.ownerName.value.trim() || '—',
    weight_kg: getWeightKgForPayload(),
    transcript: getCombinedText(),
    structured: {
      symptoms: getFieldContent(els.outSymptoms),
      exams: getFieldContent(els.outExams),
      diagnosis: getFieldContent(els.outDiagnosis),
      treatment: getFieldContent(els.outTreatment),
      summary: getFieldContent(els.outSummary),
      prescription_text: els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '',
    },
  };
}

function saveLocalApp() {
  const snap = snapshotFinalizedFromDom();
  if (!snap) return;
  finalizedPayload = snap;
  const list = loadHistory();
  const idx = list.findIndex((x) => x.id === snap.id);
  if (idx >= 0) list[idx] = snap;
  else list.unshift(snap);
  localStorage.setItem(getHistoryKey(), JSON.stringify(list.slice(0, 50)));
  renderHistory();
  els.syncHint.textContent = 'Guardado neste dispositivo — vê a lista abaixo.';
  void upsertConsultationRecord(snap);
}

function loadHistory() {
  try {
    const key = getHistoryKey();
    let raw = localStorage.getItem(key);
    if (!raw && key === 'vetvale_consultations_v1_anon') {
      raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    }
    if (!raw && activeUserId) {
      raw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (raw) localStorage.setItem(key, raw);
    }
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function loadConsultationFromHistory(item) {
  if (!item || typeof item !== 'object') return;

  clearWatchdog();
  if (recognition) {
    try {
      recognition.stop();
    } catch {
      /* */
    }
  }
  stopActiveMediaStream();

  speechLines.length = 0;
  interimBuffer = '';
  audioChunks.length = 0;
  audioBlob = null;
  mediaRecorder = null;

  const st = item.structured && typeof item.structured === 'object' ? item.structured : {};
  const animal = item.animal != null ? String(item.animal) : '';
  const species = item.species != null ? String(item.species) : '';
  const owner = item.owner != null ? String(item.owner) : '';
  const weightRaw = item.weight_kg != null ? String(item.weight_kg) : '';
  const transcript = item.transcript != null ? String(item.transcript) : '';

  els.animalName.value = animal === '—' ? '' : animal;
  els.species.value = species === '—' ? '' : species;
  els.ownerName.value = owner === '—' ? '' : owner;
  if (els.animalWeight) els.animalWeight.value = weightRaw === '—' ? '' : weightRaw;
  els.manualTranscript.value = transcript;

  setFieldContent(els.outSymptoms, st.symptoms != null && String(st.symptoms).trim() ? String(st.symptoms).trim() : '—');
  setFieldContent(els.outExams, st.exams != null && String(st.exams).trim() ? String(st.exams).trim() : '—');
  setFieldContent(els.outDiagnosis, st.diagnosis != null && String(st.diagnosis).trim() ? String(st.diagnosis).trim() : '—');
  setFieldContent(els.outTreatment, st.treatment != null && String(st.treatment).trim() ? String(st.treatment).trim() : '—');
  setFieldContent(
    els.outSummary,
    st.summary != null && String(st.summary).trim() ? String(st.summary).trim() : '—',
  );
  const rx =
    st.prescription_text != null && String(st.prescription_text).trim()
      ? String(st.prescription_text).trim()
      : '';
  if (els.prescriptionRx) {
    setFieldContent(els.prescriptionRx, rx);
    els.prescriptionRx.classList.toggle('filled', rx !== '');
  }

  toggleFilledClass(els.outSymptoms);
  toggleFilledClass(els.outExams);
  toggleFilledClass(els.outDiagnosis);
  toggleFilledClass(els.outTreatment);
  toggleFilledClass(els.outSummary);

  finalizedPayload = {
    id: item.id || crypto.randomUUID(),
    createdAt: item.createdAt || new Date().toISOString(),
    client_updated_at: item.client_updated_at || new Date().toISOString(),
    animal: animal || '—',
    species: species || '—',
    owner: owner || '—',
    weight_kg: getWeightKgForPayload(),
    transcript,
    structured: {
      symptoms: getFieldContent(els.outSymptoms),
      exams: getFieldContent(els.outExams),
      diagnosis: getFieldContent(els.outDiagnosis),
      treatment: getFieldContent(els.outTreatment),
      summary: getFieldContent(els.outSummary),
      prescription_text: els.prescriptionRx ? getFieldContent(els.prescriptionRx) : '',
    },
  };

  sessionState = 'done';
  aiFieldsLocked = false;
  renderTranscript();
  refreshSttDiag();
  setSessionUI();
  els.syncHint.textContent =
    'Consulta carregada do histórico — pode editar e usar Exportar Word / Imprimir receita.';
}

function renderHistory() {
  const list = loadHistory();
  els.historyList.innerHTML = list
    .map((item, idx) => {
      const when = new Date(item.createdAt).toLocaleString('pt-BR');
      return `<li class="history-row" data-idx="${idx}">
  <span class="history-label" role="button" tabindex="0">${escapeHtml(item.animal)} — ${escapeHtml(when)}</span>
  <button type="button" class="history-delete" data-delete-idx="${idx}" aria-label="Apagar esta consulta">Apagar</button>
</li>`;
    })
    .join('');
}

async function deleteConsultationFromSupabase(id) {
  if (!supabase || !id) return;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;
  const { error } = await supabase.from('app_consultation_records').delete().eq('id', id);
  if (error) console.warn('Supabase delete', error);
}

function deleteConsultationAtIndex(idx) {
  const list = loadHistory();
  const item = list[idx];
  if (!item) return;
  if (!confirm('Apagar esta consulta do histórico?')) return;
  const removedId = item.id;
  const next = list.filter((_, i) => i !== idx);
  localStorage.setItem(getHistoryKey(), JSON.stringify(next));
  void deleteConsultationFromSupabase(removedId);
  if (removedId && finalizedPayload?.id === removedId) {
    finalizedPayload = null;
    sessionState = 'idle';
    setSessionUI();
  }
  renderHistory();
  if (els.syncHint) els.syncHint.textContent = 'Consulta removida.';
}

function downloadAudio() {
  if (!audioBlob) return;
  const safe = (els.animalName.value || 'gravacao').replace(/[^\w\-]+/g, '_');
  saveAs(audioBlob, `vetvale_audio_${safe}_${Date.now()}.webm`);
}

async function upsertConsultationRecord(payload) {
  if (!supabase || !payload?.id) return;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;
  const { error } = await supabase.from('app_consultation_records').upsert(
    {
      id: payload.id,
      user_id: session.user.id,
      payload,
    },
    { onConflict: 'id' },
  );
  if (error) {
    console.warn('Supabase sync', error);
    if (els.authHint) els.authHint.textContent = error.message;
  }
}

async function pullRemoteConsultations() {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('app_consultation_records')
    .select('id, payload, updated_at')
    .order('updated_at', { ascending: false })
    .limit(80);
  if (error) {
    console.warn('Supabase pull', error);
    return null;
  }
  return data || [];
}

function mergeLocalAndRemote(local, remoteRows) {
  const map = new Map();
  for (const row of remoteRows) {
    const p = row.payload && typeof row.payload === 'object' ? { ...row.payload } : {};
    if (p.id) {
      map.set(p.id, { item: p, serverUpdatedAt: row.updated_at });
    }
  }
  for (const l of local) {
    if (!l?.id) continue;
    const cur = map.get(l.id);
    if (!cur) {
      map.set(l.id, { item: l, serverUpdatedAt: null });
      continue;
    }
    const lc = new Date(l.client_updated_at || l.createdAt || 0).getTime();
    const rs = new Date(cur.serverUpdatedAt || 0).getTime();
    if (rs > lc) {
      map.set(l.id, cur);
    } else {
      map.set(l.id, { item: l, serverUpdatedAt: cur.serverUpdatedAt });
    }
  }
  return [...map.values()]
    .map(({ item }) => item)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 50);
}

async function fullSyncFromCloud() {
  if (!supabase) return;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return;
  let remoteRows = await pullRemoteConsultations();
  if (!remoteRows) return;
  const local = loadHistory();
  const remoteIds = new Set(remoteRows.map((r) => r.id));
  for (const item of local) {
    if (item.id && !remoteIds.has(item.id)) {
      await upsertConsultationRecord(item);
    }
  }
  remoteRows = await pullRemoteConsultations();
  if (!remoteRows) return;
  const merged = mergeLocalAndRemote(local, remoteRows);
  localStorage.setItem(getHistoryKey(), JSON.stringify(merged));
  renderHistory();
}

function scheduleFullSyncDebounced() {
  clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => void fullSyncFromCloud(), 400);
}

function cleanupRealtime() {
  if (!supabase || !realtimeChannel) return;
  supabase.removeChannel(realtimeChannel);
  realtimeChannel = null;
}

function subscribeRealtime() {
  if (!supabase) return;
  void (async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) return;
    cleanupRealtime();
    realtimeChannel = supabase
      .channel(`vetvale-records-${session.user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'app_consultation_records',
          filter: `user_id=eq.${session.user.id}`,
        },
        () => scheduleFullSyncDebounced(),
      )
      .subscribe();
  })();
}

function updateAuthUI(session) {
  if (els.authLoggedIn) {
    if (session?.user) {
      els.authLoggedIn.hidden = false;
      if (els.authUserEmail) els.authUserEmail.textContent = session.user.email || 'Sessão ativa';
      if (els.historyTitle) els.historyTitle.textContent = 'Últimas consultas (neste dispositivo + nuvem)';
      if (els.authHint) els.authHint.textContent = '';
    } else {
      els.authLoggedIn.hidden = true;
      if (els.historyTitle) els.historyTitle.textContent = 'Últimas consultas guardadas';
    }
  }
}

function scheduleCloudPush() {
  if (!supabase || sessionState !== 'done' || !finalizedPayload) return;
  clearTimeout(cloudPushTimer);
  cloudPushTimer = setTimeout(() => {
    const snap = snapshotFinalizedFromDom();
    if (!snap) return;
    finalizedPayload = snap;
    void upsertConsultationRecord(snap);
    const list = loadHistory();
    const idx = list.findIndex((x) => x.id === snap.id);
    if (idx >= 0) list[idx] = snap;
    else list.unshift(snap);
    localStorage.setItem(getHistoryKey(), JSON.stringify(list.slice(0, 50)));
    renderHistory();
  }, 1500);
}

function bindCloudSyncOnEdit() {
  const fields = [
    els.animalName,
    els.species,
    els.ownerName,
    els.animalWeight,
    els.manualTranscript,
    els.outSymptoms,
    els.outExams,
    els.outDiagnosis,
    els.outTreatment,
    els.outSummary,
    els.prescriptionRx,
  ].filter(Boolean);
  for (const el of fields) {
    el.addEventListener('input', () => scheduleCloudPush());
    el.addEventListener('change', () => scheduleCloudPush());
  }
}

function initSupabaseAuth() {
  if (!supabase) {
    updateAuthUI(null);
    return;
  }
  supabase.auth.onAuthStateChange(async (event, session) => {
    cachedAuthSession = session;
    const next = session?.user?.id ?? null;
    if (event === 'INITIAL_SESSION') {
      activeUserId = next;
      if (session?.user?.id) migrateAnonToUserLocal(session.user.id);
      applyShellFromSession(session);
      updateAuthUI(session);
      if (session) {
        await fullSyncFromCloud();
        subscribeRealtime();
        if (els.syncHint) els.syncHint.textContent = 'Conta ligada — sincronização com Supabase ativa.';
      }
      setSessionUI();
      renderHistory();
      return;
    }
    if (event === 'SIGNED_IN' && session) {
      migrateAnonToUserLocal(session.user.id);
      activeUserId = session.user.id;
      applyShellFromSession(session);
      updateAuthUI(session);
      await fullSyncFromCloud();
      subscribeRealtime();
      setSessionUI();
      renderHistory();
      if (els.syncHint) els.syncHint.textContent = 'Conta ligada — sincronização com Supabase ativa.';
      return;
    }
    if (event === 'SIGNED_OUT') {
      activeUserId = null;
      applyShellFromSession(null);
      updateAuthUI(null);
      cleanupRealtime();
      setSessionUI();
      renderHistory();
      if (els.syncHint) els.syncHint.textContent = 'Sessão terminada. Entre de novo para usar o microfone.';
    }
  });

  if (els.btnAuthSignIn && els.btnAuthSignUp && els.btnAuthSignOut) {
    els.btnAuthSignIn.addEventListener('click', async () => {
      const email = els.authEmail?.value?.trim();
      const password = els.authPassword?.value;
      if (!email || !password) {
        if (els.authHint) els.authHint.textContent = 'Preencha email e palavra-passe.';
        return;
      }
      if (els.authHint) els.authHint.textContent = '';
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error && els.authHint) els.authHint.textContent = error.message;
    });
    els.btnAuthSignUp.addEventListener('click', async () => {
      const email = els.authEmail?.value?.trim();
      const password = els.authPassword?.value;
      if (!email || !password) {
        if (els.authHint) els.authHint.textContent = 'Preencha email e palavra-passe.';
        return;
      }
      if (els.authHint) els.authHint.textContent = '';
      const { error } = await supabase.auth.signUp({ email, password });
      if (error && els.authHint) els.authHint.textContent = error.message;
      else if (els.authHint)
        els.authHint.textContent =
          'Conta criada — confirme o email se o projeto Supabase exigir confirmação.';
    });
    els.btnAuthSignOut.addEventListener('click', async () => {
      await supabase.auth.signOut();
    });
  }
}

els.btnStart.addEventListener('click', () => startConsultation());
els.btnPause.addEventListener('click', () => pauseConsultation());
els.btnResume.addEventListener('click', () => resumeConsultation());
els.btnFinish.addEventListener('click', () => finishConsultation());
els.btnWord.addEventListener('click', () => exportWord());
els.btnSaveApp.addEventListener('click', () => saveLocalApp());
if (els.btnRxWord) els.btnRxWord.addEventListener('click', () => exportPrescriptionWord());
if (els.btnRxPrint) els.btnRxPrint.addEventListener('click', () => printPrescription());
els.btnAudio.addEventListener('click', () => downloadAudio());

els.historyList.addEventListener('click', (e) => {
  const del = e.target.closest('[data-delete-idx]');
  if (del && els.historyList.contains(del)) {
    e.preventDefault();
    e.stopPropagation();
    const idx = Number(del.getAttribute('data-delete-idx'));
    if (!Number.isNaN(idx)) deleteConsultationAtIndex(idx);
    return;
  }
  const label = e.target.closest('.history-label');
  const row = e.target.closest('li[data-idx]');
  if (!label || !row || !els.historyList.contains(row)) return;
  const idx = Number(row.getAttribute('data-idx'));
  const item = loadHistory()[idx];
  if (item) loadConsultationFromHistory(item);
});
els.historyList.addEventListener('keydown', (e) => {
  const label = e.target.closest('.history-label');
  const row = e.target.closest('li[data-idx]');
  if (!label || !row || !els.historyList.contains(row)) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  const idx = Number(row.getAttribute('data-idx'));
  const item = loadHistory()[idx];
  if (item) loadConsultationFromHistory(item);
});

els.manualTranscript.addEventListener('input', () => {
  if (!aiFieldsLocked) {
    scheduleParse();
  }
});

if (els.btnAiStruct) {
  els.btnAiStruct.addEventListener('click', () => void summarizeWithOpenRouter());
}

void (async () => {
  if (supabase) {
    const { data: authData } = await supabase.auth.getSession();
    cachedAuthSession = authData.session;
  }
  applyShellFromSession(cachedAuthSession);
  if (els.appDevNote) els.appDevNote.hidden = !!supabase;

  initSpeech();
  setSessionUI();
  applyStructured();
  void checkAiBackend();
  bindCloudSyncOnEdit();
  if (!supabase) {
    renderHistory();
  } else {
    initSupabaseAuth();
  }
})();
